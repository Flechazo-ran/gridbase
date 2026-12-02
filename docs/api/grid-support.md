# Data grid Grid Support API

## Common Rules

Base path: `/api`. Every endpoint requires the Authentication Session Cookie and `mustChangePassword=false`. Reads require `view`; Batch Write requires `edit`. Administrators have implicit access to active tables. Errors use the existing `{ code, message, details }` envelope and never expose Prisma, SQLSTATE, stack traces, or dynamic SQL.

## Record Search Extension

### `GET /api/tables/:tableId/records`

The Records list endpoint adds optional `search` (trimmed string, maximum 200 characters) while retaining `limit` 1-200 and `offset >= 0`.

```http
GET /api/tables/<table-id>/records?limit=200&offset=0&search=处理中
```

Search uses case-insensitive containment across active Fields only:

- text and long text values;
- number, currency, date, and checkbox textual forms;
- single-select Option labels;
- multi-select Option labels, including soft-deleted labels retained for history.

Deleted Fields and deleted Records are excluded. Results keep the stable Records ordering by `createdAt ASC, id ASC`. Search is current-table only; Views View filters/sorts/groups are not applied. PostgreSQL values are parameterized with Prisma tagged SQL.

## Batch Write

### `POST /api/tables/:tableId/records/batch-write`

Requires `edit`. A request may contain versioned updates, client-correlated creates, or both:

```json
{
  "updates": [
    {
      "id": "record-uuid",
      "version": 3,
      "data": {
        "field-uuid": "updated value"
      }
    }
  ],
  "creates": [
    {
      "clientId": "clipboard-row-2",
      "data": {
        "field-uuid": "new value"
      }
    }
  ]
}
```

Response status is 200:

```json
{
  "updated": [
    {
      "id": "record-uuid",
      "version": 4,
      "data": {}
    }
  ],
  "created": [
    {
      "clientId": "clipboard-row-2",
      "record": {
        "id": "new-record-uuid",
        "version": 1,
        "data": {}
      }
    }
  ]
}
```

### Limits and Request Validation

- at least one update or create is required;
- maximum 500 combined rows;
- maximum 5000 submitted cells;
- updated Record IDs must be unique;
- create `clientId` values must be unique and at most 100 characters;
- every updated Record must be active and belong to the route table;
- every expected version is a positive safe integer;
- the configured 2MB JSON body limit is still enforced.

### Transaction and Version Semantics

The complete request runs in one PostgreSQL transaction. Update IDs and unique Field locks use stable ordering. Existing rows use Records conditional version updates and increment on success. Creates start at version 1. Field normalization, required, readonly, Option, unique, Record ownership, and Audit rules are identical to individual Record writes.

One stale Record, invalid value, unique collision, or database failure rolls back all Record and Audit changes. Each successful row writes the existing generic `RECORD_UPDATED` or `RECORD_CREATED` Audit event with batch metadata and a common batch ID.

## Clipboard Boundary

TSV parsing and user-facing conversion are frontend concerns. The browser converts labels, booleans, dates, and numeric text into canonical JSON values before calling Batch Write. The server never trusts that conversion and applies the complete Record Engine validation again. Clipboard text is data only and is never evaluated or executed.

## Historical Option Metadata

### `GET /api/tables/:tableId/fields?includeDeletedOptions=true`

The optional query retains the default Tables and fields behavior when omitted. With `true` and `view` permission, select Fields return active and soft-deleted Options. Each Option includes:

```json
{
  "id": "option-uuid",
  "label": "旧状态",
  "isDeleted": true,
  "deletedAt": "2026-08-09T00:00:00.000Z"
}
```

This metadata supports historical rendering only. Record writes still reject newly selected deleted Option IDs.

## Errors

Data grid adds or reuses:

- `INVALID_BATCH_WRITE_REQUEST`
- `BATCH_WRITE_LIMIT_EXCEEDED`
- `RECORD_VERSION_CONFLICT` (409)
- `UNIQUE_FIELD_CONFLICT` (409)
- `FIELD_VALIDATION_ERROR`
- `REQUIRED_FIELD_MISSING`
- `READONLY_FIELD_WRITE`
- `FIELD_OPTION_NOT_FOUND`
- `FIELD_NOT_FOUND`
- `FIELD_NOT_IN_TABLE`
- `TABLE_NOT_FOUND`
- `FORBIDDEN`

Batch validation and conflict errors identify safe structural details such as a Record or Field ID, expected/actual version, and configured row/cell limit. They do not include database implementation details.
