# Records Records API

## Common Rules

Base path: `/api`. Every endpoint requires the Authentication HttpOnly Session Cookie and `mustChangePassword=false`. Dynamic `data` is a JSON object whose keys are active Field UUIDs. Strict DTO whitelisting rejects undeclared properties.

Errors use the common envelope:

```json
{
  "code": "RECORD_VERSION_CONFLICT",
  "message": "Record 已被其他请求修改，请刷新后重试",
  "details": {
    "recordId": "uuid",
    "expectedVersion": 1,
    "actualVersion": 2
  }
}
```

## Permission Matrix

| Endpoint operation | Ordinary user | Administrator |
| --- | --- | --- |
| List/get | `view`, `edit`, or `manage` | Active tables |
| Create/update/cell update | `edit` or `manage` | Active tables |
| Delete/batch delete | `manage` | Active tables |

`view` writes and `edit` deletes return `403 FORBIDDEN`. Deleted tables deny every Record endpoint.

## Record Shape

```json
{
  "id": "record-uuid",
  "tableId": "table-uuid",
  "data": {
    "field-uuid": "value"
  },
  "version": 2,
  "createdBy": "user-uuid",
  "updatedBy": "user-uuid",
  "createdAt": "2026-08-08T00:00:00.000Z",
  "updatedAt": "2026-08-08T00:01:00.000Z"
}
```

`version` is a JSON-safe positive integer. `data` exposes only active Field keys; soft-deleted Field history remains in database JSONB but is not returned.

## Endpoints

### `GET /api/tables/:tableId/records`

Requires `view`. Query parameters:

- `limit`: integer 1-200, default 100;
- `offset`: integer >= 0, default 0.

Response:

```json
{
  "items": [],
  "total": 0,
  "limit": 100,
  "offset": 0
}
```

Only active Records from the route table are returned, ordered by `createdAt ASC, id ASC`. View filters, sorts, groups, and search are deferred.

### `POST /api/tables/:tableId/records`

Requires `edit`. Request:

```json
{
  "data": {
    "text-field-uuid": "Example",
    "number-field-uuid": 12.5,
    "single-select-field-uuid": "option-uuid"
  }
}
```

The transaction loads active metadata, validates every submitted key and value, normalizes blanks, enforces all required Fields and unique values, inserts the Record at version 1, writes `RECORD_CREATED` Audit, and returns 201.

### `GET /api/records/:recordId`

Requires `view` on the Record's active table. A soft-deleted Record returns `RECORD_NOT_FOUND`.

### `PATCH /api/records/:recordId`

Requires `edit`. Request:

```json
{
  "version": 3,
  "data": {
    "field-a-uuid": "new value",
    "field-b-uuid": null
  }
}
```

This is a merge patch: omitted fields remain unchanged and `null` explicitly clears a submitted field. All changes, unique checks, the conditional version update, and `RECORD_UPDATED` Audit are one transaction. A successful request increments the version even when values are unchanged.

### `PATCH /api/records/:recordId/cells/:fieldId`

Requires `edit`. Request:

```json
{
  "version": 3,
  "value": 20
}
```

The Field must be active and belong to the Record's table. The same validation, required/readonly/unique, and optimistic-lock rules apply. Success returns the complete current Record DTO and writes `RECORD_CELL_UPDATED` with `metadata.fieldId`.

### `DELETE /api/records/:recordId?version=3`

Requires `manage`. The expected version is mandatory in the query. Success soft-deletes the row, increments its stored version, retains data, writes `RECORD_DELETED`, and returns:

```json
{ "success": true }
```

### `POST /api/tables/:tableId/records/batch-delete`

Requires `manage`. Request:

```json
{
  "records": [
    { "id": "record-a-uuid", "version": 3 },
    { "id": "record-b-uuid", "version": 7 }
  ]
}
```

The array must contain 1-500 unique IDs. Every Record must be active, belong to the route table, and match its expected version. The complete batch and per-Record Audit rows commit or roll back together. Success returns:

```json
{ "success": true, "deletedCount": 2 }
```

## Value Rules

- Missing key is the canonical blank value.
- `null` clears a field.
- Whitespace-only text, empty date/single-select string, and empty multi-select array clear the key.
- Checkbox `false` is stored.
- Number/currency values must be finite, safely representable JSON numbers within configured precision; the API never rounds.
- Date-only values store strict `YYYY-MM-DD`; time values require a timezone and store canonical UTC ISO 8601.
- Select values are Option UUIDs, never labels.
- Multi-select rejects duplicates and stores IDs in stable Option order.
- New deleted Option selections are rejected; untouched or explicitly unchanged historical deleted IDs may remain.
- `required` rejects blank resulting values.
- `readonly` rejects every external write, including administrators.
- Deferred Field types return `FIELD_TYPE_NOT_WRITABLE`.

## Unique and Version Conflicts

`uniqueValue` applies to normalized nonblank values among active Records in the same table/Field. Transaction-scoped PostgreSQL advisory locks are acquired in Field UUID order before the existence check and write. Conflicts return `409 UNIQUE_FIELD_CONFLICT`. A soft-deleted Record releases its value.

Every existing-Record mutation uses a database condition on ID, expected version, and active state. Stale writes return `409 RECORD_VERSION_CONFLICT`; they never overwrite the winning request.

## Errors

Records uses:

- `RECORD_NOT_FOUND`
- `RECORD_VERSION_CONFLICT` (409)
- `FIELD_VALIDATION_ERROR`
- `REQUIRED_FIELD_MISSING`
- `READONLY_FIELD_WRITE`
- `UNIQUE_FIELD_CONFLICT` (409)
- `FIELD_TYPE_NOT_WRITABLE`
- `FIELD_OPTION_NOT_FOUND`
- `FIELD_NOT_FOUND`
- `FIELD_NOT_IN_TABLE`
- `INVALID_BATCH_REQUEST`
- `FIELD_CONSTRAINT_CONFLICT` (409)
- `TABLE_NOT_FOUND`
- `FORBIDDEN`

Prisma errors, PostgreSQL SQLSTATE values, and stack traces are not part of normal API responses.

## Deferred Features

The formal DataGrid, Excel-like cell UI, multi-cell paste, search interaction, relations, views, formulas, lookup/rollup, attachments, and restore are not Records APIs. Data grid will consume these Record and Cell endpoints for the Grid.
