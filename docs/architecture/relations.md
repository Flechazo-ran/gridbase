# Relations Relations

Relations adds one-way `relation` Fields without generating reverse Fields. A relation config is `{ targetTableId, multiple }`; the target may be the source table itself. Relation configuration and `uniqueValue` are immutable/unsupported after creation, and relation Fields are not valid primary Fields.

`record_relations` is the only authoritative storage for relation edges. `records.data` stores ordinary dynamic values only. Record API responses materialize active edge IDs into `data[fieldId]` and provide permission-aware `relationDisplay` metadata. Writes validate source edit permission, target table identity, active target records, duplicate IDs, required/readonly rules, and target view permission in the same transaction as the Record version update.

Edges use ordered positions and soft deletion. Historical edges to deleted target Records remain displayable as `已删除记录：<label>` and may be removed, but deleted targets cannot be newly linked. Deleted relation Fields retain their historical edges. Target table deletion is blocked while an active relation Field in another active table points at it.

Relation options use server-side search and pagination (default 50, maximum 100), target primary-field display, and duplicate-label-safe record IDs. Target permissions are checked on every request; inaccessible targets are redacted and never expose IDs through DTOs, search, clipboard, or picker. Relation list materialization batch-loads edge and target rows for the page and does not perform per-cell queries.

The disposable `test:relations:performance` harness creates 10,000 target Records and verifies that the picker returns a bounded first page and server-side search result. It records timings for observation without making a brittle latency threshold part of correctness.

DataGrid registers a relation renderer/editor and Record drawers expose relation controls. Clipboard relation writes intentionally require the picker because labels can be ambiguous; View/Filter/Sort/Group remain Views, and reverse relation, lookup/rollup, formula, attachments, import/export and trash restore remain deferred.
