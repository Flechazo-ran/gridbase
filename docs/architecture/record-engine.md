# Records Record Engine

## Scope

Records adds the business-neutral Record API over the Core schema `records` model. It implements dynamic value validation, Record constraints, optimistic locking, soft delete, transaction-safe uniqueness, table permissions, Audit, and metadata/data compatibility checks.

The Record engine does not add a DataGrid, spreadsheet-style cell UI, multi-cell paste, relations, views, formulas, files, restore, or private-data migration. Data grid owns the formal Grid experience.

## Metadata-Driven Storage

Every dynamic row remains one row in the shared `records` PostgreSQL table. `records.table_id` identifies its configured `data_tables` row and `records.data` is a JSONB object. The system never executes `CREATE TABLE` from a user-supplied table name.

JSONB keys are immutable Field UUIDs, not labels or positions:

```json
{
  "d5591b2a-0000-4000-8000-000000000001": "示例",
  "b5270000-0000-4000-8000-000000000002": 12.5
}
```

Renaming or reordering a field therefore does not migrate Record data. A soft-deleted Field key remains in raw JSONB for future restore, while normal Record DTOs expose values only for current active Fields.

## Blank and Normalization

The canonical blank representation is a missing JSON key. `null`, whitespace-only text, an empty date/single-select string, and an empty multi-select array remove the key. Checkbox `false` is a nonblank value.

`FieldValueValidator` is the single validation and normalization boundary for all external Record writes and metadata compatibility checks:

| Type | Stored value |
| --- | --- |
| `text`, `long_text` | Original nonblank string, including meaningful surrounding whitespace |
| `number`, `currency` | Finite safe JSON number within configured precision; never rounded |
| `date` without time | Strict `YYYY-MM-DD` |
| `date` with time | Canonical ISO 8601 UTC timestamp |
| `checkbox` | Boolean only |
| `single_select` | One stable Option UUID |
| `multi_select` | Duplicate-free Option UUIDs in stable option order |

`attachment`, `relation`, `lookup`, `formula`, and `rollup` remain non-writable and return `FIELD_TYPE_NOT_WRITABLE`.

Deleted Option IDs remain in existing raw Record history. An unchanged field is preserved, and an explicit submission may retain an already-present deleted Option ID. New selection of a deleted Option is rejected. Data grid will provide the final deleted-option label presentation.

## Required and Readonly

Create validates every active `required` Field. PATCH merges only submitted keys, then validates the resulting Record. Clearing a required cell returns `REQUIRED_FIELD_MISSING`.

Every external Record endpoint rejects a submitted `readonly` Field with `READONLY_FIELD_WRITE`, including requests from system administrators. Future formula/lookup/rollup computation must use a dedicated internal write path. A `required=true, readonly=true` Field without existing/system values can intentionally make external create impossible; Records does not bypass either flag.

## Unique Values and Advisory Locks

Nonblank values of an active `uniqueValue` Field are unique among active Records in the same dynamic table. Comparison uses the normalized JSONB value. Text comparison is case-sensitive. Soft-deleted Records do not occupy a value.

Each create/update transaction:

1. sorts changed unique Field IDs lexicographically;
2. acquires `pg_advisory_xact_lock(hashtextextended(tableId + ':' + fieldId, 0))` for each Field through a parameterized Prisma tagged query;
3. checks normalized JSONB equality among active Records, excluding the current Record on update;
4. writes only after all checks pass.

Lock ordering prevents multi-field deadlocks. A hash collision can only add serialization; it cannot weaken correctness. There is no unsafe raw query or dynamic SQL identifier.

## Optimistic Locking

Create starts at `version=1`. PATCH, cell PATCH, delete, and every batch-delete item require a positive safe expected version. The database mutation predicate always contains:

```text
id = recordId
AND version = expectedVersion
AND deleted_at IS NULL
```

Success increments `version` atomically. A preliminary comparison improves error latency but never replaces the conditional database write. When a zero-row update still has an active Record, the API returns `409 RECORD_VERSION_CONFLICT` with expected and actual versions. Thus two concurrent writes from the same version produce exactly one success and one 409; silent overwrite is impossible.

## Transactions and Soft Delete

Create combines the Record and Audit insert in one transaction. Multi-field PATCH validates and writes all fields as one mutation. Delete sets `deleted_at`, increments version, preserves JSONB, and writes Audit. Batch delete validates all IDs, table ownership, active state, and versions before conditional mutations; any failure rolls back every Record and Audit row.

Record list uses bounded offset pagination (`limit` default 100, maximum 200), filters by `table_id` and `deleted_at`, and orders by creation time then UUID. It does not implement Views view filtering or sorting.

## Permissions

User administration `PermissionService` remains the only authorization rank implementation:

| Operation | Required permission |
| --- | --- |
| List/get | `view` |
| Create/update/cell update | `edit` |
| Delete/batch delete | `manage` |
| System administrator | Implicit access to active tables |

An active table is still required for administrators. A deleted table denies every Record operation.

## Audit

Record create, update, cell update, delete, and each batch item write `RECORD_*` events through the shared `AuditWriter`. Rows include `record_id`, `table_id`, before/after data snapshots, table-name snapshot, and a generic primary-field-based `recordDisplay`. A select primary resolves labels from active or soft-deleted option metadata. Authentication secrets never enter Record Audit.

## Metadata Compatibility

Tables and fields Field updates now validate existing active Records in the same transaction before changing metadata:

- `required: false -> true` rejects any blank Record;
- `uniqueValue: false -> true` rejects duplicate nonblank normalized values;
- config changes validate every current nonblank value through `FieldValueValidator` and reject incompatible precision/date changes;
- readonly toggles need no migration;
- field type remains immutable.

No automatic value conversion occurs. A failed check returns `FIELD_CONSTRAINT_CONFLICT` and leaves metadata unchanged.

## Records / Data grid Boundary

Records provides the durable Record and Cell APIs needed by a Grid. Data grid will add the formal DataGrid, Excel-like cell interaction, multi-cell paste, search interaction, and final deleted-option historical label presentation. Those presentation features are intentionally absent here.
