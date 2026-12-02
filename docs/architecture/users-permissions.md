# User administration User Management and Table Permissions

## Scope

User administration adds administrator-operated user management and reusable table-level authorization. It answers whether an authenticated user may view, edit, or manage an existing data table. It does not add Table, Field, Record, grid, relation, formula, attachment, trash, or business-migration APIs.

The Core schema schema already contains `users`, `data_tables`, `table_permissions`, and `audit_logs`, while Authentication added `auth_sessions`. Those models and their existing constraints satisfy User administration, so no User administration database migration is required.

## User Management Boundaries

The initial administrator remains owned by the Authentication idempotent seed. `POST /api/users` always creates an active ordinary user with `is_admin=false` and `must_change_password=true`. The temporary password uses the same Authentication PasswordService primitives and Argon2id parameters as every other password write.

Usernames are immutable because they are stable login identifiers. Active, non-deleted usernames remain case-insensitively unique through the Core schema partial index. `PATCH /api/users/:userId` accepts only `displayName` and `status`; strict DTO validation rejects attempts to write `username`, `isAdmin`, password hashes, or timestamps.

User administration does not expose `is_admin` editing. This avoids adding role administration, administrator promotion/demotion, or last-administrator recovery rules. A current administrator cannot disable their own account and cannot use the reset-password endpoint on themselves; personal password changes continue through the Authentication change-password flow.

Disabling a user keeps their `table_permissions` rows so the authorization assignment can be restored if the account is re-enabled. The status change and revocation of every active database Session occur in one transaction. Re-enabling never restores revoked Sessions, so the user must log in again.

Administrator password reset updates the Argon2id hash, sets `must_change_password=true`, and revokes all active Sessions in one transaction. Temporary passwords and hashes are never returned, logged, or written to Audit.

Admin endpoints compose the existing `AuthGuard` and `PasswordChangedGuard` with `AdminGuard`. The API remains the security boundary: unauthenticated requests return 401 and authenticated non-admin requests return `403 FORBIDDEN`. The Web admin route also renders an explicit 403 state and does not issue admin data requests for ordinary users.

## Permission Model

The stable permission type and rank live in `packages/shared`:

| Permission | Rank | Meaning |
| --- | ---: | --- |
| `none` | 0 | No table access |
| `view` | 10 | View, search, filter, and sort |
| `edit` | 20 | `view` plus create and update records |
| `manage` | 30 | `edit` plus delete, import, and shared-view/data management |
| `admin` | 100 | Implicit system-administrator access |

Ranks implement `manage >= edit >= view >= none`. System administrators bypass stored permission rows, but an active table must still exist: a deleted or unknown table is denied even for administrators. Deleted, disabled, or missing users receive no effective permission through runtime authorization.

User administration uses a sparse permission model. A missing `table_permissions` row is exactly `none`. Saving `none` deletes the row; only `view`, `edit`, and `manage` are stored. Administrators never receive redundant permission rows, and attempts to write their matrix return `ADMIN_HAS_IMPLICIT_PERMISSIONS`.

## Complete Replacement

`GET /api/users/:userId/permissions` returns every non-deleted data table for an ordinary user, materializing missing rows as `none`. Tables are ordered by `position` and then `name`. An administrator target is marked `implicitAdmin=true` and has no editable matrix.

`PUT /api/users/:userId/permissions` is a complete replacement for all current non-deleted data tables. Omitted active tables become `none`. The service validates the target user, administrator restriction, permission values, duplicate IDs, and every table ID before any write. Unknown or deleted tables reject the entire request.

Replacement runs in one serializable PostgreSQL transaction. Existing rows for active tables are deleted, then the non-`none` set is inserted and the Audit event is written. Any failure rolls back the complete matrix and its Audit record.

## Reusable PermissionService

`PermissionService` owns `getEffectivePermission`, numeric rank resolution, `canViewTable`, `canEditTable`, `canManageTable`, and their `require*` forms. Database access stays in `PermissionsRepository`; controllers do not query Prisma directly.

Tables and fields Table and Field APIs and later Record/View features must call this service instead of reproducing string comparisons in controllers. Permission decisions never inspect table names or other business-specific values.

## Minimal Audit Writer

User administration introduces write-only, business-neutral `AuditWriter` infrastructure. It records user creation, display/status updates, disable/enable, administrator password reset, and table-permission replacement. Metadata contains only identifiers and event types. Permission before/after data contains `tableId` and permission values.

Passwords, password hashes, raw Session tokens, token hashes, and `SESSION_SECRET` are prohibited from Audit. Audit querying, administration, retention UI, and a business audit page remain outside User administration.

## Scope Boundary

User administration owns administrator user management, Session revocation caused by user administration, and table-level authorization infrastructure over existing `data_tables` rows. Tables and fields may consume PermissionService and begins Table/Field APIs. Record CRUD, DataGrid, relations, views, formulas, import/export, attachments, trash, audit administration, and private business migration remain later work.
