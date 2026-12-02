# Authentication Authentication Architecture

## Scope

Authentication establishes username/password authentication and a durable server-side login identity. It adds `auth_sessions` as one authentication infrastructure table alongside, but not inside, the 14 Core schema core multitable tables.

Implemented endpoints:

| Method | Endpoint | Purpose |
|---|---|---|
| `POST` | `/api/auth/login` | Verify credentials and create a database Session |
| `GET` | `/api/auth/me` | Resolve the current user from the Session Cookie |
| `POST` | `/api/auth/change-password` | Change password and rotate every user Session |
| `POST` | `/api/auth/logout` | Revoke the current Session and clear its Cookie |

User management, administrator password reset, table permissions, and all multitable business APIs remain outside Authentication.

## Why Database Sessions

The browser stores only an opaque random token in an HttpOnly Cookie. It does not store JWTs, passwords, or bearer tokens in LocalStorage. This prevents frontend JavaScript from reading the credential and makes logout, account disablement, password rotation, and explicit Session revocation take effect on the next request.

Database Sessions are appropriate for this internal V1 because authorization state can be checked centrally and revoked without maintaining a token deny-list. PostgreSQL is already the system of record, so Authentication does not add Redis.

## Password Storage

Passwords use the maintained `argon2` Node package and Argon2id with:

- memory cost: 19,456 KiB
- time cost: 2
- parallelism: 1
- maximum length: 128 characters
- default minimum length: 10 characters, configured by `PASSWORD_MIN_LENGTH`

The policy intentionally prioritizes length and does not impose uppercase, number, or symbol composition rules. Password changes reject the current password as the new password. Plaintext passwords are used only for immediate verification or hashing and are never stored or logged.

## Session Token Handling

Login generates 32 cryptographically random bytes and encodes them as an opaque browser token. The raw token is sent only through the Cookie response header and is never returned in JSON.

The database stores:

```text
HMAC-SHA256(SESSION_SECRET, raw_session_token)
```

The resulting 64-character hex digest is stored in unique `auth_sessions.token_hash`. HMAC prevents a database-only compromise from making token verification possible without the deployment Secret. `SESSION_SECRET` is required, contains at least 32 characters, lives only in environment configuration, and is never committed. Rotating it invalidates existing Sessions by design.

## Cookie Policy

The default Cookie name is `imt_session`, configurable with `SESSION_COOKIE_NAME`.

| Attribute | Rule |
|---|---|
| `HttpOnly` | Always `true` |
| `SameSite` | `Lax` |
| `Path` | `/` |
| `Secure` | `false` for development HTTP; `true` when `NODE_ENV=production` |
| `Domain` | Not set |
| `Expires` | Matches `auth_sessions.expires_at` |

The Web app calls one same-origin `/api` client with `credentials: include`; the Next.js development rewrite forwards those calls to `API_ORIGIN`. Direct cross-origin development remains restricted to `WEB_ORIGIN` with CORS credentials enabled. Wildcard CORS is not used.

## Session Lifetime and Validation

`SESSION_TTL_HOURS` defaults to 12. A Session is valid only when all conditions hold:

```text
revoked_at IS NULL
AND expires_at > NOW()
AND user exists
AND user.deleted_at IS NULL
AND user.status = 'active'
```

The AuthGuard performs these checks on every protected request, so a disabled or soft-deleted user loses access immediately even when the Cookie has not expired. `last_seen_at` updates only after a five-minute stale window to avoid a database write on every request.

`auth_sessions` uses a database-generated UUID, unique token hash, user and expiration indexes, and an active-user partial index. Its user foreign key uses `ON DELETE CASCADE`; deleting an identity cannot leave orphan Sessions.

## Password Change and Session Rotation

Password change requires an authenticated Session, the correct current password, and a policy-compliant different password. One PostgreSQL transaction:

1. replaces `users.password_hash` and sets `must_change_password = false`;
2. revokes every active Session for that user;
3. inserts a new Session with a newly generated token.

The transaction commits before the API replaces the Cookie. The previous Cookie and every other existing user Session are therefore invalid after success.

## Initial Administrator

`pnpm db:seed` creates `admin / admin` only when no active administrator exists. It hashes the fixed default password with Argon2id, leaves the `must_change_password` flag false, and performs no update when any active administrator already exists, including a renamed administrator or one with a changed password. The default credentials are not configured through environment variables.

The Seed performs a case-insensitive lookup compatible with the active username partial unique index. Re-running it leaves an existing active administrator unchanged and does not overwrite the password. No default password exists in source code or documentation.

## Optional Password Change

The initial administrator does not receive a forced password-change requirement. Login returns the safe user DTO, and the Web app leaves password changes to the user's choice.

The change-password endpoint requires authentication and remains available from the account menu. Password changes revoke the user's existing sessions under the current session design.

## Login Abuse and Error Semantics

Only `POST /api/auth/login` uses the NestJS in-memory throttler. Defaults are 10 attempts per 60 seconds per tracker and are configurable through `LOGIN_RATE_LIMIT_MAX` and `LOGIN_RATE_LIMIT_WINDOW_MS`. This is suitable for the single API instance V1; a distributed limiter belongs to a future multi-instance deployment design.

Unknown usernames and wrong passwords both return `401 INVALID_CREDENTIALS` with the same body. A disabled account is revealed only after its correct password has been verified. Throttling returns the common API envelope with `429 TOO_MANY_LOGIN_ATTEMPTS`.

API user DTOs contain only `id`, `username`, `displayName`, `isAdmin`, and `mustChangePassword`. Password hashes, token hashes, raw tokens, and Secrets are excluded.

## Scope Boundary

Authentication answers “who is the current user?” and provides reusable authentication primitives. User administration owns user management and table-permission business behavior. Table/Field APIs, records, grids, relations, views, formulas, files, audit business behavior, trash, and private-data migration belong to their respective components.
