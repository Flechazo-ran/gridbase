# Views Views and Query Engine

## Metadata model and defaults

Views adds public Grid Views over the existing metadata-driven `data_tables`, `data_fields`, and `records` models. A View is a named, ordered definition over one Table. It never copies Records and it never creates a physical PostgreSQL table.

Every active Table must have at least one active Grid View. The Table-create transaction now creates the Table, default primary Field, and default View named `全部记录` atomically. The data-only `views_default_views_backfill` migration adds exactly one default View to older active Tables that have none; it skips deleted Tables and Tables that already have a View. The last active View cannot be deleted.

## Public Views and permissions

All users with `view`, `edit`, or `manage` permission see the same ordered active View list. `created_by` is audit/history metadata, not a private owner or ACL boundary. Views does not add personal Views or View-level permissions.

`view` and `edit` users may apply transient filters, sorts, groups, hidden fields, field order, widths, and frozen columns. These changes stay in the browser's effective definition and reset on reload or View switch. Only `manage` users and administrators may create, rename, update, delete, reorder, or save public Views. Table schema writes remain administrator-only.

## Definition and layout

Filter, sort, and group rows persist Field UUIDs and ordered positions. `views.config` is strictly validated and normalized to `filterConjunction`, `hiddenFieldIds`, `fieldOrder`, `columnWidths`, and `frozenFieldIds`; unknown keys, deleted Fields, and cross-Table Fields are rejected.

`fieldOrder` is a partial override. Valid configured Fields appear first, and active Fields not listed are appended by metadata position. A newly created Field therefore appears automatically in existing Views. `hiddenFieldIds` affects Grid columns only; hidden values remain available to filters and the Record drawer. Column widths are integers from 80 through 600 pixels. Frozen Fields must be active, visible, and a prefix of the effective visible order so sticky offsets remain deterministic.

## Query engine

`RecordQueryService` is the canonical implementation behind `POST /api/tables/:tableId/records/query`. It validates bounded filters (20), sorts (5), groups (2, following the frozen V1 limit), search (200 characters), and pagination (maximum page size 200). Saved Views and transient Workspace changes both produce the same query request; the engine is not coupled to a `viewId`.

Allow-listed operators compile to parameterized `Prisma.sql` fragments. Client input never selects an SQL operator or identifier, and user-created Table and Field names are never interpolated into SQL. Search is always combined with the filter expression using `AND`. Filtering, sorting, group ordering, counting, and pagination remain in PostgreSQL rather than loading Records into Node.js.

Text and long text filters are case-insensitive. Number and currency use numeric comparisons. Date values use strict date or timestamp parsing. Checkbox preserves `false` as a nonblank value. Single-select and multi-select rules use stable Option UUIDs. Relation filters use set-based `EXISTS` predicates over active relation edges.

Sort supports text/long text, number/currency, date, checkbox, and single select; single select uses Option position and label rather than UUID. Group supports text, number/currency, date, checkbox, and single select. Formula, lookup, rollup, attachment, multi-select sort/group, and relation sort/group are rejected with explicit unsupported-type errors. Group ordering precedes ordinary sort ordering, and every result ends with stable `created_at ASC, id ASC` tie-breakers. Blank values are always last.

## Pagination, grouping, and races

The API returns at most 200 Records per page with `total`, `limit`, and `offset`. The Workspace keeps the Data grid AbortController and generation guard, and fingerprints the complete effective query so a late Table, View, search, filter, sort, or group response cannot replace newer state.

The browser inserts group headers only after the server has ordered the loaded Records. Header generation compares each Record with the previously loaded Record, including page boundaries, and supports two nested levels. Record rows and group headers share the virtualized flattened row model; grouping does not disable virtualization or cause a full-dataset browser load. Group counts are intentionally not shown because the loaded page is not an all-record aggregate.

## Relation security and history

Every Relation filter, including `is_empty` and `is_not_empty`, requires target-Table view permission. Without it, query execution returns `RELATION_TARGET_FORBIDDEN` before returning Records or counts. Saved View reads retain only the source Relation Field/operator and omit target values, so target IDs and labels are not exposed through View DTOs or errors.

Saved filters may continue to reference soft-deleted Options or target Records so historical relationships remain queryable. New pickers offer active values only. Saved Relation filters resolve current IDs through the permission-checked Relation Options boundary; active search results and historical selected results are returned separately, allowing the UI to show `已删除记录：<label>` without making a deleted target newly selectable.

## Dependencies, audit, and deletion

Filter, sort, and group references are semantic dependencies. `FieldDependencyService` blocks Field deletion and reports the active View IDs and dependency types. Layout-only references are not semantic dependencies; Field deletion transactionally prunes the Field from every active View's order, hidden IDs, widths, and frozen IDs before soft-deleting the Field.

Table and View deletion remain soft delete. Deleting a Table does not remove its Views or definition rows, preserving future restore behavior. Saved View writes replace the complete definition in one transaction and audit `VIEW_CREATED`, `VIEW_UPDATED`, `VIEW_DELETED`, or `VIEWS_REORDERED`. Local transient changes are neither persisted nor audited.

## Scope boundary

Views consumes Records Record validation and Relations Relation security but does not add Formula, Lookup/Rollup, Attachment, personal Views, View ACLs, Relation sorting/grouping, or Record-copy behavior. Formula begins in Formulas and Lookup/Rollup in Computed fields.
