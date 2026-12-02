# Trash and audit Trash and Audit Administration

## Scope

Trash and audit adds an administrator-only Trash Center and read-only Audit administration. It does not change existing DELETE endpoints: Table, Field, Record, View and Attachment removal remain soft deletes. Permanent deletion is exposed only through the explicit Trash purge endpoint.

Supported Trash resource types are `table`, `field`, `record`, `view` and `attachment`. Users and Field Options are not independent Trash resources. The normal workspace continues to exclude deleted resources.

Business configuration, legacy migration, production backup/restore, scheduled retention, automatic purge, Kanban, Calendar and Gantt remain outside this component's scope.

## Lifecycle and Authorization

All Trash and Audit routes require an authenticated administrator who has completed the initial password change. Table `manage` permission does not grant Trash or Audit access.

```text
active -> soft deleted -> restored
                       -> permanently purged
```

Restore and database purge changes run in PostgreSQL transactions with explicit resource/Record row locks and the Records advisory locks where unique values are involved. A successful operation writes its Audit event in the same transaction. Validation failure changes neither the resource nor Audit. Purge requires the literal confirmation `PERMANENT_DELETE`.

## Restore Rules

Record restore requires an active Table and revalidates all current active Fields. Required values, Select Option references, field values and dynamic unique constraints are enforced. Unique checks reuse the Records advisory-lock key, so restore competes safely with concurrent create/update. A successful restore clears `deleted_at`, increments `version` exactly once and preserves data, outgoing Relation history and active Attachment links. Deleted child resources are never restored recursively. Formula, Lookup and Rollup remain dynamically materialized and are not written to `records.data`.

Table restore checks active case-insensitive name uniqueness and active Relation targets. It restores only the Table row. Existing permissions and Records remain in place; separately deleted Fields, Views and Records remain deleted.

Field restore requires an active Table, a unique active name, valid current config and valid dependencies. Relation targets must be active. Formula and computed metadata continue to use stable Field IDs. Historical values under the Field UUID are scanned without normalization; incompatibility rejects restore instead of rewriting Record JSON. Restoring a Field does not reconstruct pruned View layout entries. Partial View ordering makes the Field appear by its metadata position.

View restore preserves config, filters, sorts and groups. Its Table and every semantic Field dependency must be active. A name or dependency conflict rejects restore; definitions are never silently pruned.

Attachment restore operates on the deleted `record_attachments` link and Attachment metadata. The Record, Table and writable Attachment Field must be active, bytes must exist, the Field limit must allow another file, and `expectedRecordVersion` must match. Metadata, link, position, Record version and Audit update atomically. The version increments exactly once. Restoring a Record does not restore a separately removed Attachment link, and a missing file does not block Record restore.

Primary Fields are not auto-created or auto-selected by restore. Existing Tables and fields primary type rules remain authoritative.

## Permanent Purge Guards

Record purge accepts only a deleted Record. Any inbound active Relation edge blocks the operation with `TRASH_RESOURCE_IN_USE`; purge never edits source Records or fans out version changes. When safe, the Record, outgoing relations and links are removed. Orphan Attachment metadata and bytes are purged, while shared/recoverable attachments remain.

Table purge accepts only a deleted Table containing zero active or deleted Records. Incoming active Relation metadata also blocks it. Only after those checks may Table permissions, Fields, Options, Views and View definition rows be physically removed. The API never cascades permanent deletion through business Records.

Field purge accepts only a deleted Field whose Table contains no Record rows and whose stable ID is absent from View, Formula, Relation, Lookup and Rollup dependencies. It does not scrub JSONB keys from historical Records. Safe purge removes Field Options and metadata.

View purge removes only a deleted View and its filter/sort/group rows. It does not alter Fields or Records.

Attachment purge removes deleted links. Metadata and bytes are removed only when no active or recoverable link remains. Purge does not mutate the active Record version.

## Attachment Physical Purge

Physical deletion uses Node `fs` APIs only. The server validates its UUID-sharded storage key and rejects traversal, absolute paths, NUL and symlinks. It then writes a server-generated manifest and renames bytes into `FILE_STORAGE_ROOT/.purge` before the database transaction.

```text
validate -> manifest -> rename to .purge -> database transaction
         -> commit: unlink staged bytes and manifest
         -> rollback: rename bytes to original location
```

The startup reconciler reads only valid server manifests. If Attachment metadata still exists it restores the final file; if metadata is gone it removes staged bytes. Malformed manifests are ignored and logged. Reconciliation is technical consistency work, not timed business retention.

## Audit Administration

Audit remains append-only. There are no Audit create, update or delete routes. List and detail endpoints use stable `created_at DESC, id DESC` order, bounded page sizes and server-side filters. Audit has no cascading foreign keys to Tables, Fields, Records, Views or Attachments, so resource purge cannot erase history.

The API derives safe resource identity from stable metadata snapshots. The DTO recursively redacts password, Session, token, Secret, hash, storage key/path, filesystem and binary keys. It never mutates historical Audit rows. Deleted actors remain addressable by stored `user_id`; display information is best effort.

Trash search covers only Table, Field, View, Record primary display and Attachment filename metadata. It does not search arbitrary Record JSON or file content. Audit search is limited to actor and safe event/display snapshots. Both endpoints paginate in PostgreSQL and return at most 100 rows.

The Admin UI exposes `/admin/trash` and `/admin/audit-logs`. Trash has resource tabs, filters, restore conflict feedback and an irreversible confirmation text gate. Audit has filters and a read-only detail Drawer using escaped formatted JSON; raw HTML rendering is not used.

## Performance and Security

Trash and Audit filtering, counting, ordering and pagination execute in PostgreSQL. The API fetches only the requested page and caps `pageSize` at 100; it does not load a full fixture into Node for filtering. The disposable local smoke observed Trash first-page queries at 18.2 ms for 1k, 8.4 ms for 5k and 7.6 ms for 10k deleted Records. The 10k Audit first page observed 8.9 ms and the filtered page 8.1 ms. These figures are observations, not an SLA.

Lifecycle IDs and file paths are server-controlled. Purge rejects active resources, missing confirmation, traversal and symlinks. Trash DTOs expose only safe display metadata, Audit DTOs recursively redact sensitive keys, and non-admin requests receive no resource oracle.

## Scope Boundary

Trash and audit completes Trash lifecycle and Audit administration. It does not implement Business configuration business configuration or Legacy migration legacy data migration, and it does not read private legacy files.
