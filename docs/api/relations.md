# Relations Relation API

## Relation Field

`POST /api/tables/:tableId/fields` accepts `fieldType=relation` with `config.targetTableId` (active table UUID) and `config.multiple` (boolean). Admin only. Relation `uniqueValue=true` returns `RELATION_UNIQUE_NOT_SUPPORTED`. `PATCH /api/fields/:fieldId` cannot change relation config and returns `RELATION_CONFIG_IMMUTABLE`.

Relation configuration accepts only `targetTableId` and `multiple`; unknown keys and inactive target tables are rejected. A Relation Field cannot be selected as the table primary Field. Active relation Field creation and all structure writes remain administrator-only.

## Relation options

`GET /api/fields/:fieldId/relation-options?search=&limit=50&offset=0` requires source view and target view (or admin). It returns only active target Records with primary-field display labels and `{ recordId, label, isDeleted:false }`. Search is server-side and bounded to 100 items per request.

The disposable `pnpm test:relations:performance` smoke test loads 10,000 target Records, checks a 100-item first page, and checks server-side label search without returning the full target set.

`search` is case-insensitive and evaluates the target table primary-field display value. The endpoint preserves stable target Record ordering, exposes duplicate labels with distinct Record IDs, and never returns soft-deleted target Records.

## Record values

Create, merge PATCH, Cell PATCH and Batch Write accept single relation UUIDs or multiple UUID arrays. Relation IDs are written to `record_relations`, never to JSONB. Responses materialize accessible IDs and include `relationDisplay`; inaccessible targets return `accessible:false` with no IDs or labels. Target table mismatch, deleted/new targets, duplicate IDs, readonly, required, version and permissions use the common error envelope.

Relation replacement soft-deletes removed edges, preserves historical edges and positions, and updates the Record version exactly once. All relation validation, edge writes and Audit rows run in the surrounding Record transaction.

The following existing Record endpoints accept relation values under the same transaction and optimistic-version rules as ordinary Fields:

- `POST /api/tables/:tableId/records` requires source `edit`;
- `PATCH /api/records/:recordId` requires source `edit`;
- `PATCH /api/records/:recordId/cells/:fieldId` requires source `edit`;
- `POST /api/tables/:tableId/records/batch-write` requires source `edit` and is all-or-nothing.

The caller also needs `view` on every relation target table. A missing target permission returns `403 RELATION_TARGET_FORBIDDEN`; read DTOs are redacted instead of exposing target IDs or labels.

## Read, search, and history

`GET /api/records/:recordId` and `GET /api/tables/:tableId/records` materialize accessible relation IDs into `data[fieldId]` and return `relationDisplay[fieldId]`. If target access is missing, they return only `{ accessible: false, values: [] }` for that Field. Current-table Record search includes relation labels only when the caller can view the referenced target table.

Existing edges to a soft-deleted target Record remain readable as a deleted display value and may be removed. They cannot be newly created. Deleting a Relation Field hides it from Record DTOs without deleting historical edge rows. Deleting a target table while an active Relation Field in another active table references it returns `409 TABLE_IN_USE`.

## Errors

Relation operations use the common error envelope and can return `RELATION_FIELD_NOT_FOUND`, `RELATION_CONFIG_INVALID`, `RELATION_CONFIG_IMMUTABLE`, `RELATION_UNIQUE_NOT_SUPPORTED`, `RELATION_TARGET_TABLE_NOT_FOUND`, `RELATION_TARGET_NOT_FOUND`, `RELATION_TARGET_DELETED`, `RELATION_TARGET_TABLE_MISMATCH`, `RELATION_TARGET_FORBIDDEN`, `FIELD_VALIDATION_ERROR`, `REQUIRED_FIELD_MISSING`, `READONLY_FIELD_WRITE`, `RECORD_VERSION_CONFLICT`, and `TABLE_IN_USE`.
