# Data grid DataGrid Workspace

## Scope

Data grid adds the formal data-entry Workspace over the Records Record Engine. It includes permission-aware table navigation, a virtualized DataGrid, dynamic cell renderers and editors, Record drawers, keyboard and rectangular selection, TSV copy/paste, transactional batch write, current-table search, optimistic-conflict recovery, deleted-option history display, and 10k smoke verification.

Relation fields, relation pickers, persisted views, filter/sort/group builders, formulas, lookup/rollup, attachment upload, import/export, restore, and private-data migration remain outside this component's scope.

## Workspace Architecture

Authenticated users with `mustChangePassword=false` enter `/`. The home route requests the permission-filtered table list and redirects to the first accessible `/tables/:tableId`. Users without a table receive a role-specific empty state. The Workspace shell preserves the existing administrator routes and shows only API-authorized active tables in its sidebar.

Each table route loads table metadata, active fields with historical option metadata, and the first Record page. An `AbortController` cancels obsolete metadata and Record requests. A generation counter prevents a late table/search response from replacing newer state even when a transport ignores cancellation.

## Table and Row Virtualization

TanStack Table owns column definitions and row models. `@tanstack/react-virtual` owns vertical row virtualization with a 42px estimate and overscan 15. Only viewport-adjacent rows exist in the DOM; headers remain sticky and the table width supports horizontal scrolling. Column virtualization and persisted width/frozen-column settings are intentionally deferred.

Records load from the server in pages of 200. Scrolling near the loaded tail requests the next offset. The Grid never requests 1k/5k/10k rows as its initial page. Table changes and search changes reset loaded rows to offset zero.

## Renderer and Editor Registries

`cellRendererRegistry` and `cellEditorRegistry` map stable shared `FieldType` values to isolated components. The eight basic types have formal renderers and editors: text, long text, number, currency, date, checkbox, single select, and multi select. Future types render a non-editable fallback and can be registered without restructuring the Grid.

Number and currency display respects normalized precision. Currency uses `Intl.NumberFormat`. Date-only values use the configured Tables and fields format, while time values display local browser time. Select Records continue to store Option UUIDs, never labels.

## Active Cell and Range Selection

The Grid keeps one active coordinate plus anchor and extent coordinates. Click selects a cell; Shift+click and Shift+Arrow extend a rectangle. Plain Arrow navigation collapses the range. Enter opens the registered editor, Escape cancels, and Tab/Shift+Tab commits and moves horizontally. Focus remains on the Grid controller outside edit mode so navigation does not scatter DOM focus across thousands of cells.

## Clipboard Pipeline

Copy converts the selected rectangle to user-readable canonical values, then `serializeClipboardMatrix` produces quoted TSV. Tabs, CRLF/LF, quotes, and embedded newlines round-trip through the standalone parser. Currency copies a canonical number, checkbox copies `TRUE/FALSE`, and Select values copy labels.

Paste follows a strict pipeline:

1. parse clipboard text into a rectangular matrix;
2. reject an out-of-range target or append while search is active;
3. convert every cell using its Field metadata;
4. report the exact failing row and Field without sending partial data;
5. partition existing rows into versioned updates and overflow rows into client-correlated creates;
6. submit one Batch Write request.

Frontend conversion is usability validation only. The server revalidates field types, required/readonly rules, stable Options, uniqueness, ownership, and versions.

## Transactional Batch Write

Paste must be atomic because a visible matrix represents one user action. The API accepts at most 500 rows and 5000 cells, sorts updated Record IDs for stable optimistic-lock order, sorts unique Field locks, and runs every update/create/Audit entry in one PostgreSQL transaction. Any invalid value, stale version, unique conflict, or write failure rolls back the whole matrix.

Successful updates increment their Record version. Creates start at version 1 and return their client ID with the created Record. The Grid replaces updated rows and appends created rows without a full reload when no search is active.

## Version Conflict UX

Cell edits, drawer saves, batch paste, and batch delete never auto-overwrite a 409 result. Cell and drawer conflicts offer "加载最新" for the affected Record. Batch conflicts explain that the whole operation was not saved and refresh the current list. The user must review current server state before retrying.

## Search

The toolbar debounces search and restarts pagination at offset zero. PostgreSQL searches active Fields only. Text, long text, number, currency, date, and checkbox use case-insensitive textual matching; select and multi-select use Option labels, including soft-deleted historical labels. SQL values are passed through Prisma tagged parameters. Field names and table names never become SQL identifiers.

## Deleted Options

The Grid requests `includeDeletedOptions=true` on the existing fields endpoint. Option DTOs expose `isDeleted` and `deletedAt`. Active values render normal tags; deleted values render `已删除：<label>`; missing metadata renders a non-crashing unknown-option fallback. Editors filter deleted Options so history can be displayed without permitting reselection.

## Permission-Aware Editing

`view` can read only. `edit` can create and update but cannot delete. `manage` can create, update, and delete. Administrators have implicit access to active tables. A readonly Field remains non-editable for every role. UI disabling is only an ergonomic mirror; User administration `PermissionService` and Records validation remain the security boundary.

## Record Drawer

The create Drawer validates required inputs and normalizes date/blank values before calling Record Create. The detail Drawer displays all active Fields, permits versioned update when authorized, exposes deletion only to manage/admin, and shows version/timestamps. Deferred or readonly Fields render without external write controls.

## 10k Strategy

Disposable PostgreSQL smoke tests build 1k, 5k, and 10k Records. Each API first-page request returns 200 items and a total count; search remains server-side. A 10k component test verifies the virtualizer receives all logical rows while only mocked viewport rows render in the DOM. The test intentionally avoids brittle absolute latency gates and records observations for later optimization.

## Scope Boundaries

Relations owns Relation Field and Relation Picker behavior. Views owns View CRUD, filter, sort, group, hidden-field persistence, and related UI. Data grid does not introduce placeholders that imply those capabilities already exist.
