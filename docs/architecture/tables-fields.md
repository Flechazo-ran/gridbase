# Tables and fields Dynamic Tables and Basic Fields

## Scope

Tables and fields adds business-neutral metadata management for dynamic data tables, fields, primary fields, and select options. Administrators can configure a multitable structure; authenticated ordinary users can read only structures allowed by the User administration `PermissionService`.

The engine does not create a PostgreSQL table per user-defined table. All definitions remain rows in `data_tables`, `data_fields`, and `field_options`; future values remain in the shared `records` model. Record CRUD, cell editing, DataGrid, relations, views, formulas, files, restore, and private-data migration are outside this component's scope.

The Core schema schema already provides positions, JSONB config, soft-delete columns, primary-field linkage, and case-insensitive partial unique indexes. No Tables and fields migration is required.

## Table Metadata

`TablesController` delegates to `TablesService`, which delegates persistence to `TablesRepository`. Controllers never query Prisma. Active tables are ordered by `position`, then `created_at`, then `id` for stable results.

Creating a table uses one serializable PostgreSQL transaction:

1. compute the next active position;
2. insert `data_tables` with `primary_field_id=NULL`;
3. insert a default `text` field named `名称` at position 0;
4. connect `data_tables.primary_field_id` to that field;
5. write one `TABLE_CREATED` Audit event;
6. commit.

Any failure rolls back the table, default field, primary-field link, and Audit event. A table created through the API therefore cannot remain active without a valid primary field.

Active table names are unique case-insensitively. PostgreSQL remains the concurrency authority, while the service maps the unique constraint to `TABLE_NAME_ALREADY_EXISTS`. Soft-deleting a table releases that active-name constraint.

Table reorder is a complete replacement of the active set. Every active ID must appear exactly once; duplicate, unknown, missing, or deleted IDs reject the entire serializable transaction. Position is rewritten as `0..n-1`, and one `TABLES_REORDERED` Audit event records the before and after orders.

## Primary Field

The primary field is the main display field, identified only by `data_tables.primary_field_id`. Field position does not determine whether a field is primary, and reordering fields never changes it.

Tables and fields permits these primary-field types:

- `text`
- `long_text`
- `number`
- `currency`
- `date`
- `single_select`

`checkbox` and `multi_select` are not suitable primary display values. Deferred field types are also excluded. The target must be active and belong to the same active table. The shared `PRIMARY_FIELD_ALLOWED_TYPES` definition is consumed by both API and Web.

A primary field is not forced to `required=true`. Primary means preferred display identity, not a non-null database key. Future record presentation may fall back to a record identifier or a consistent placeholder.

## Field Type Boundary

The database enum intentionally retains all 13 long-term types. Tables and fields can create only eight basic types:

| Available now | Deferred |
| --- | --- |
| `text` | `attachment` |
| `long_text` | `relation` |
| `number` | `lookup` |
| `currency` | `formula` |
| `date` | `rollup` |
| `checkbox` | |
| `single_select` | |
| `multi_select` | |

The stable lists live in `packages/shared` as `ALL_FIELD_TYPES` and `BASIC_EDITABLE_FIELD_TYPES`. Attempts to create a deferred type return `FIELD_TYPE_NOT_AVAILABLE`; the Admin UI does not offer placeholder entries.

Field type is immutable after creation. `PATCH /api/fields/:fieldId` does not declare `fieldType`, and the global whitelist validation rejects it rather than silently ignoring it. Type conversion would require record migration and is a separate future workflow.

## Field Config Validation

`FieldConfigValidator` normalizes and validates config by field type. Unknown keys are rejected with `INVALID_FIELD_CONFIG`.

| Type | Normalized config |
| --- | --- |
| `text`, `long_text`, `checkbox`, `single_select`, `multi_select` | `{}` |
| `number` | `{ "precision": 0 }`, integer precision 0-10 |
| `currency` | `{ "currency": "CNY", "precision": 2 }`, uppercase 3-letter currency and integer precision 0-6 |
| `date` | `{ "includeTime": false, "format": "YYYY-MM-DD" }`, boolean time flag and format `YYYY-MM-DD` or `YYYY/MM/DD` |

The backend is the final source of defaults even though the Web form starts with matching values.

Field names are case-insensitively unique among active fields in the same table. Positions are table-local. Field reorder uses the same transactional complete-replacement semantics as table reorder and does not move fields across tables.

## Field Dependencies and Soft Delete

`FieldDependencyService` protects the current primary field and existing structural foreign-key references from `view_filters`, `view_sorts`, and `view_groups`. Deleting the primary field returns `CANNOT_DELETE_PRIMARY_FIELD`; other active dependencies return `FIELD_IN_USE` with dependency types.

Formula, lookup, and rollup config scans are intentionally deferred until those features are opened. Tables and fields does not invent their dependency formats.

Deleting a field sets `deleted_at` instead of removing the row. For `single_select` and `multi_select`, all active options are soft-deleted in the same transaction. Deleted fields and options are excluded from reads, and their names or labels can be reused by new active metadata.

## Field Options

Only `single_select` and `multi_select` own `field_options`. Options have stable UUIDs so future record values can refer to identity rather than mutable label text. Labels are active, field-local, case-insensitively unique. Color is either null or a short safe token matching `^[a-zA-Z0-9_-]{1,30}$`; it is presentation metadata, not executable CSS.

Option reorder is a transactional complete replacement of one field's active options. Delete is always soft delete. Reads never return deleted options, but the retained metadata can later support historical-value presentation.

## Soft-Deleted Tables and Permissions

Deleting a table sets `data_tables.deleted_at`. Fields, options, future records, views, and `table_permissions` are not physically removed. Retaining permission rows allows Trash/Restore to restore the prior authorization assignments.

The permissions UI and `GET /api/tables` list only active tables. `PermissionService` treats an unknown or deleted table as denied for all users, including administrators. A missing permission row remains exactly `none`.

## Authorization

Every endpoint composes `AuthGuard` and `PasswordChangedGuard`. Read behavior is:

- administrators can read every active table and its active fields/options;
- ordinary users need effective `view`, `edit`, or `manage` permission;
- an ordinary user's table list omits `none` and missing permission rows;
- direct reads of an active table without permission return `403 FORBIDDEN`;
- unknown or deleted metadata returns its `*_NOT_FOUND` error.

All structure writes are administrator-only. User administration `manage` is a business-data permission, not schema-administrator authority.

## Audit

The User administration `AuditWriter` records business-neutral structure events:

`TABLE_CREATED`, `TABLE_UPDATED`, `TABLE_DELETED`, `TABLES_REORDERED`, `PRIMARY_FIELD_CHANGED`, `FIELD_CREATED`, `FIELD_UPDATED`, `FIELD_DELETED`, `FIELDS_REORDERED`, `FIELD_OPTION_CREATED`, `FIELD_OPTION_UPDATED`, `FIELD_OPTION_DELETED`, and `FIELD_OPTIONS_REORDERED`.

Before/after data contains identifiers and changed metadata. Reorder uses one aggregate event rather than one event per position. Passwords, Session tokens, hashes, Secrets, and private business content are never included. Audit query and administration remain unimplemented.

## Tables and fields / Records Boundary

Tables and fields stores `required`, `readonly`, and `uniqueValue` as validated field metadata. This component does not implement the Record API, so these flags do not enforce record writes here. Records must implement their Record CRUD behavior, transactions, unique-value concurrency controls, and value validation.

This frozen boundary is intentional: Tables and fields proves configurable table structure, while Records begins business-data storage and enforcement.
