# Tables and fields Tables and Fields API

## Common Rules

Base path: `/api`. Authentication uses the Authentication HttpOnly Session Cookie. Every endpoint requires an authenticated user with `mustChangePassword=false`.

Structure reads reuse the User administration table permission model. Structure writes are always system-administrator-only; an ordinary user's `manage` permission does not grant schema changes.

Errors use the common envelope:

```json
{
  "code": "TABLE_NOT_FOUND",
  "message": "数据表不存在或已删除",
  "details": {}
}
```

Unauthenticated requests return 401. Authenticated ordinary users attempting administrator-only operations return `403 FORBIDDEN`. Strict DTO whitelisting rejects undeclared properties.

## Response Shapes

Table response:

```json
{
  "id": "uuid",
  "name": "测试数据表",
  "description": "可选描述",
  "position": 0,
  "primaryFieldId": "uuid",
  "primaryField": {
    "id": "uuid",
    "name": "名称",
    "fieldType": "text"
  },
  "fieldCount": 1,
  "createdAt": "2026-08-07T00:00:00.000Z",
  "updatedAt": "2026-08-07T00:00:00.000Z",
  "effectivePermission": "manage"
}
```

Field response:

```json
{
  "id": "uuid",
  "tableId": "uuid",
  "name": "金额",
  "fieldType": "currency",
  "position": 1,
  "required": false,
  "readonly": false,
  "uniqueValue": false,
  "config": { "currency": "CNY", "precision": 2 },
  "isPrimary": false,
  "options": [],
  "createdAt": "2026-08-07T00:00:00.000Z",
  "updatedAt": "2026-08-07T00:00:00.000Z"
}
```

Option response:

```json
{
  "id": "uuid",
  "fieldId": "uuid",
  "label": "已完成",
  "color": "green",
  "position": 0,
  "createdAt": "2026-08-07T00:00:00.000Z"
}
```

Deleted fields/options are never embedded in these responses. Non-select fields always return `options: []`.

## Table Endpoints

| Method | Endpoint | Access | Behavior |
| --- | --- | --- | --- |
| `GET` | `/api/tables` | authenticated | Admin: every active table. Ordinary user: active tables with `view`, `edit`, or `manage`. |
| `GET` | `/api/tables/:tableId` | admin or `requireView` | Read one active table. |
| `POST` | `/api/tables` | admin | Transactionally create a table and default `名称` text primary field. |
| `PATCH` | `/api/tables/:tableId` | admin | Update name and/or description. |
| `DELETE` | `/api/tables/:tableId` | admin | Soft-delete the table. |
| `PATCH` | `/api/tables/reorder` | admin | Replace the complete active-table order. |
| `PATCH` | `/api/tables/:tableId/primary-field` | admin | Select an active same-table primary field. |

`GET /api/tables` is ordered by `position`, `createdAt`, then `id`. Missing permission rows and explicit `none` are omitted for ordinary users. Administrators receive `effectivePermission: "manage"`.

Create request:

```json
{
  "name": "测试数据表",
  "description": "可选描述"
}
```

`name` is trimmed, non-empty, and at most 120 characters. Active names are unique case-insensitively. `description` is optional or null. The transaction computes the next position, creates the table, creates the default field, sets `primaryFieldId`, writes Audit, and commits atomically.

Update request accepts only:

```json
{
  "name": "重命名后的数据表",
  "description": null
}
```

Reorder request:

```json
{
  "tableIds": ["uuid-1", "uuid-2", "uuid-3"]
}
```

This is complete replacement, not a partial move. Every active table ID must appear exactly once. On success, positions become `0, 1, 2...` in one transaction.

Primary-field request:

```json
{
  "fieldId": "uuid"
}
```

Allowed primary types are `text`, `long_text`, `number`, `currency`, `date`, and `single_select`. The field must be active and belong to the requested active table. This operation does not force `required=true` and does not reorder fields.

Table errors include `TABLE_NOT_FOUND`, `TABLE_NAME_ALREADY_EXISTS`, `FIELD_NOT_FOUND`, `FIELD_NOT_IN_TABLE`, `INVALID_PRIMARY_FIELD_TYPE`, `INVALID_REORDER_PAYLOAD`, and `FORBIDDEN`.

## Field Endpoints

| Method | Endpoint | Access | Behavior |
| --- | --- | --- | --- |
| `GET` | `/api/tables/:tableId/fields` | admin or `requireView` | List active fields and active options in stable order. |
| `POST` | `/api/tables/:tableId/fields` | admin | Create one Tables and fields basic field at the next active position. |
| `PATCH` | `/api/fields/:fieldId` | admin | Update field metadata; type and position are immutable here. |
| `DELETE` | `/api/fields/:fieldId` | admin | Soft-delete an unreferenced, non-primary field. |
| `PATCH` | `/api/tables/:tableId/fields/reorder` | admin | Replace the complete active-field order for one table. |

Create request:

```json
{
  "name": "金额",
  "fieldType": "currency",
  "required": false,
  "readonly": false,
  "uniqueValue": false,
  "config": {
    "currency": "CNY",
    "precision": 2
  }
}
```

Available create types are exactly:

`text`, `long_text`, `number`, `currency`, `date`, `checkbox`, `single_select`, `multi_select`.

`attachment`, `relation`, `lookup`, `formula`, and `rollup` return `FIELD_TYPE_NOT_AVAILABLE`. They remain database enum values for future capabilities but are not placeholder features.

Update request accepts any subset of:

```json
{
  "name": "新的字段名",
  "required": true,
  "readonly": false,
  "uniqueValue": true,
  "config": {}
}
```

`fieldType`, `position`, `tableId`, primary status, timestamps, and options are not accepted. `fieldType` is immutable after creation.

Field reorder request:

```json
{
  "fieldIds": ["uuid-1", "uuid-2"]
}
```

Every active field in the target table must appear exactly once. Duplicate, missing, unknown, deleted, and cross-table IDs reject the entire transaction. The primary field is unchanged.

Deleting the current primary field returns `CANNOT_DELETE_PRIMARY_FIELD`. References from existing view filters, sorts, or groups return `FIELD_IN_USE` with dependency types. Deleting a select field soft-deletes its active options in the same transaction.

Field errors include `TABLE_NOT_FOUND`, `FIELD_NOT_FOUND`, `FIELD_NAME_ALREADY_EXISTS`, `FIELD_TYPE_NOT_AVAILABLE`, `INVALID_FIELD_CONFIG`, `CANNOT_DELETE_PRIMARY_FIELD`, `FIELD_IN_USE`, `INVALID_REORDER_PAYLOAD`, and `FORBIDDEN`.

## Config Rules

Missing config is normalized by field type. Unknown keys are rejected.

| Field type | Accepted and normalized config |
| --- | --- |
| `text`, `long_text`, `checkbox`, `single_select`, `multi_select` | `{}` only |
| `number` | `{ "precision": 0 }`; integer 0-10 |
| `currency` | `{ "currency": "CNY", "precision": 2 }`; uppercase three-letter currency; integer precision 0-6 |
| `date` | `{ "includeTime": false, "format": "YYYY-MM-DD" }`; format is `YYYY-MM-DD` or `YYYY/MM/DD` |

Invalid types, values, or keys return `INVALID_FIELD_CONFIG` without exposing Prisma or PostgreSQL details.

`required`, `readonly`, and `uniqueValue` are metadata in Tables and fields. Record write enforcement belongs to Records because this API does not perform Record CRUD.

## Field Option Endpoints

| Method | Endpoint | Access | Behavior |
| --- | --- | --- | --- |
| `GET` | `/api/fields/:fieldId/options` | admin or field table `requireView` | List active options ordered by position, creation time, and ID. |
| `POST` | `/api/fields/:fieldId/options` | admin | Create an option at the next active position. |
| `PATCH` | `/api/field-options/:optionId` | admin | Update label and/or color. |
| `DELETE` | `/api/field-options/:optionId` | admin | Soft-delete an option. |
| `PATCH` | `/api/fields/:fieldId/options/reorder` | admin | Replace the complete active-option order for one field. |

Create request:

```json
{
  "label": "已完成",
  "color": "green"
}
```

Update request accepts `label` and/or `color`. Label is trimmed, non-empty, at most 120 characters, and case-insensitively unique among active options in one field. Color may be null or a safe token matching `^[a-zA-Z0-9_-]{1,30}$`.

Options exist only for `single_select` and `multi_select`. Other field types return `FIELD_TYPE_HAS_NO_OPTIONS` for option operations.

Reorder request:

```json
{
  "optionIds": ["uuid-1", "uuid-2", "uuid-3"]
}
```

Every active option for the field must appear exactly once. Duplicate, missing, unknown, deleted, and cross-field IDs return `INVALID_REORDER_PAYLOAD`, and no position changes are committed.

Option errors include `FIELD_NOT_FOUND`, `FIELD_OPTION_NOT_FOUND`, `FIELD_OPTION_ALREADY_EXISTS`, `FIELD_TYPE_HAS_NO_OPTIONS`, `INVALID_FIELD_OPTION_COLOR`, `INVALID_REORDER_PAYLOAD`, and `FORBIDDEN`.

## Soft Delete and Audit

Table, field, and option DELETE endpoints return:

```json
{ "success": true }
```

They set `deleted_at`; they do not physically remove structure rows. Table delete deliberately retains `table_permissions`. Active reads and the permission matrix exclude deleted tables, and `PermissionService` denies them.

Every successful structure write records one corresponding Audit event. Reorders record one aggregate before/after event. The API does not expose an Audit query endpoint in Tables and fields.
