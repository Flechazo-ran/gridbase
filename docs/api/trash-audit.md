# Trash and audit Trash and Audit API

All endpoints require the Session Cookie, completed first password change and system administrator access. Normal users, including `manage`, receive `403 FORBIDDEN`.

## Trash List

`GET /api/admin/trash`

Query parameters:

| Name | Meaning |
|---|---|
| `resourceType` | `table`, `field`, `record`, `view`, or `attachment` |
| `tableId` | Limit results to one Table |
| `search` | Safe display metadata only |
| `deletedFrom`, `deletedTo` | ISO date-time bounds |
| `page` | Default 1 |
| `pageSize` | Default 50, maximum 100 |

Response:

```json
{
  "items": [{
    "resourceType": "record",
    "id": "uuid",
    "name": "Primary display",
    "tableId": "uuid",
    "tableName": "Table",
    "deletedAt": "2026-08-11T00:00:00.000Z",
    "restorable": true,
    "purgeable": true,
    "blockedReason": null
  }],
  "total": 1,
  "page": 1,
  "pageSize": 50
}
```

The DTO never exposes full Record data, Attachment storage keys/paths/hash, binary content or unrelated Relation targets.

## Restore

`POST /api/admin/trash/:resourceType/:id/restore`

Record, Table, Field and View bodies are `{}`. Attachment restore requires:

```json
{ "expectedRecordVersion": "5" }
```

Record restore revalidates current required, type, Option and unique constraints and increments version once. Table restore keeps permissions and does not restore children. Field restore validates current config, dependencies and historical values. View restore preserves its full definition. Attachment restore validates active ownership, writable Field, bytes, limit and Record version.

## Permanent Purge

`POST /api/admin/trash/:resourceType/:id/purge`

```json
{ "confirmation": "PERMANENT_DELETE" }
```

The operation is irreversible. Missing or incorrect confirmation returns `PURGE_CONFIRMATION_REQUIRED`. Active resources return `TRASH_RESOURCE_NOT_DELETED`.

Record purge blocks inbound active Relations. Table purge blocks any Record row and active incoming Relation metadata. Field purge blocks any Record row or schema/View dependency. View purge removes only the View definition. Attachment purge uses staged file deletion and retains bytes when another active or recoverable link exists. Audit always survives.

## Audit List

`GET /api/admin/audit-logs`

Query parameters: `page`, `pageSize`, `actorId`, `action`, `resourceType`, `tableId`, `recordId`, `from`, `to`, and `search`. Page size defaults to 50 and is capped at 100. `from` and `to` must be ISO date-times with `from <= to`.

Ordering is `created_at DESC, id DESC`.

## Audit Detail

`GET /api/admin/audit-logs/:auditLogId`

Returns actor identity, action, resource identity, safe before/after snapshots, redacted metadata, IP and creation time. Passwords, Session/token data, Secrets, hashes, storage keys/paths, filesystem information and binary content are recursively replaced with `[REDACTED]`.

Audit is append-only. The API intentionally has no POST, PATCH or DELETE Audit endpoints.

## Errors

- `TRASH_ITEM_NOT_FOUND`
- `TRASH_RESOURCE_NOT_DELETED`
- `TRASH_RESOURCE_IN_USE`
- `TRASH_RESOURCE_NOT_EMPTY`
- `TRASH_RESTORE_CONFLICT`
- `TRASH_RESTORE_DEPENDENCY_CONFLICT`
- `PURGE_CONFIRMATION_REQUIRED`
- `ATTACHMENT_FILE_MISSING`
- `ATTACHMENT_LIMIT_EXCEEDED`
- `RECORD_VERSION_CONFLICT`
- `FIELD_CONSTRAINT_CONFLICT`
- `UNIQUE_FIELD_CONFLICT`
- `INVALID_AUDIT_QUERY`
- `AUDIT_LOG_NOT_FOUND`

Errors use the common `{ code, message, details }` contract and do not include Prisma, SQL, server paths or stack traces.
