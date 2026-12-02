# Member permissions Member and Permission Management

## Reused authorization architecture

Member permissions keeps the Authentication/04 architecture. Authentication uses the immutable
`users.username` login identifier, Argon2id password hashes, database-backed
`auth_sessions`, `AuthGuard`, and `PasswordChangedGuard`. Table authorization is
a sparse user-to-table assignment in `table_permissions`; a missing row means
`none`. No role table, ACL, ABAC, or second permission system is introduced.

The effective rank is `none < view < edit < manage < admin`. `admin` is not a
stored table permission: an active `User.isAdmin` receives implicit access to
every active table. Member and permission endpoints additionally use
`AdminGuard`. Ordinary `manage` permission never grants member management,
schema administration, Trash, or system Audit access.

| Level | Effective capability |
| --- | --- |
| `none` | No table metadata, Record, View, search, Relation, Attachment, Import, or Export access |
| `view` | Read Records and metadata; search, filter, sort, group, public Views, authorized Relation/Attachment reads |
| `edit` | `view` plus Record create/update, batch write, editable Relation and Attachment mutations |
| `manage` | `edit` plus Record delete, public View management, Import and Export |
| `admin` | System administration plus implicit `manage` on every active table |

Table and Field structure writes remain system-admin-only, matching the frozen
Tables and fields contract. Trash restore/purge, Audit administration, member lifecycle,
password reset, and permission mutation are also system-admin-only.

## Core tables and business surfaces

The Web resolves business surfaces from the permission-filtered `GET /api/tables`
response. All surfaces for one physical table therefore inherit exactly the same
effective permission.

| Physical table | Business surfaces |
| --- | --- |
| 客户合同信息表 | 客户合同信息表, 客户管理, 合同管理 |
| 标准参编情况表 | 标准参编情况表, 参编预览 |

A missing physical table in the authorized response removes every mapped
Sidebar entry. Direct `/tables/:tableId` navigation checks that response before
loading Fields or Views, then renders a safe denied state. The API remains the
security boundary and independently returns `403 FORBIDDEN`.

## Member lifecycle and management UI

`/admin/members` is the System Settings entry for members and permissions. It
reuses the User administration user and permission APIs and keeps the historical
`/admin/users` and `/admin/permissions` routes compatible. The member table shows
the stable account name, status, both core-table permissions, and reliable last
login time. A simple Select edits the two physical-table assignments.

`POST /api/users` creates an active ordinary member with a temporary Argon2id
password and forced first-login password change. `PATCH /api/users/:id` enables
or disables without deleting history. Disable revokes every active Session in
the same transaction; authentication also checks current user status on every
request. Password reset rotates the hash, revokes Sessions, and never returns or
audits plaintext or hashes.

The API does not expose `isAdmin` mutation. System administrators have implicit,
non-editable table permissions; an administrator cannot disable themselves or
reset their own password through member administration. This prevents the sole
administrator from self-demoting or self-disabling without a username-specific
escape hatch.

## API authorization matrix

| Resource/operation | Required access |
| --- | --- |
| Table list/get, Field list, Record GET/query | `view` |
| Record POST/PATCH/cell/batch write | `edit` |
| Record DELETE/batch delete | `manage` |
| View list/get | `view` |
| View create/update/delete/reorder | `manage` |
| Relation options | source `view` and target `view` |
| Relation mutation | source `edit` and target `view` |
| Attachment download | linked table `view`, checked per request |
| Attachment upload/remove/reorder | linked table `edit` |
| Import preview/validate/commit/cancel | `manage` |
| Export | `manage`; every Relation/Lookup/Rollup target also needs `view` |
| Table/Field structure and Formula metadata | system admin |
| Trash and system Audit | system admin |
| Users and permissions | system admin |

Permission replacement is a complete, serializable transaction. It validates
all active table IDs and permission values, writes only non-`none` rows, returns
the final effective matrix, and appends `TABLE_PERMISSIONS_UPDATED` Audit data.
There is no Session permission cache, so the next API authorization decision
reads current user and table permission state.

## Audit and security boundaries

Existing append-only Audit conventions record `USER_CREATED`, `USER_ENABLED`,
`USER_DISABLED`, password reset, and permission replacement with actor, target
member, before/after state, table IDs, IP, and timestamp. Passwords, password
hashes, raw Session tokens, token hashes, and secrets are excluded.

DataGrid derives editability from the server-supplied effective permission.
`view` prevents cell editors, keyboard edits, paste writes, create/delete/bulk
actions, Attachment mutations, and write API calls. Toolbar actions for delete,
Import, Export, and View persistence follow the frozen `manage` boundary.

## Verification and known limits

The Member permissions matrix covers system admin, contract viewer, participation editor,
mixed permissions, disabled member, direct URL denial, direct API denial, and
cross-table Relation isolation. Existing negative integration suites cover
Records, Views, Relations, Import/Export, Attachments, Trash/Audit, and the
customer-contract workflow. Browser tests retain console and `pageerror` guards.

Known limits remain intentional: V1 has no email invitations, SSO/OAuth,
departments, custom roles, row/field ACL, personal Views, or administrator
promotion UI. Administrator recovery remains an operational deployment concern;
Member permissions deliberately does not add an unsafe role-mutation endpoint.
