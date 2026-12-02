# Import and export: Excel and CSV Import/Export

Import and export adds generic XLSX/CSV data exchange to the metadata-driven Record Engine. It does not create physical PostgreSQL tables from user input, persist uploaded files as business data, create Attachment rows, or introduce business-specific mapping rules.

## Permission contract

Record Import and blank-template download require effective `edit` permission. Actual data Export and shared View export planning require `manage` permission. System administrators have implicit access. `view` receives `403 FORBIDDEN` for all three operations. There is no export-permission toggle UI.

The frozen permission meanings are:

- `view`: read, search, filter, sort, and use public Views;
- `edit`: `view` plus Record create/update, blank template download, and validated Import;
- `manage`: `edit` plus delete, batch delete, actual data Export, and public View management;
- `admin`: system administration plus implicit permission on every active table.

## Import workflow

The workflow is `Upload -> Preview -> Mapping -> Validate -> Confirm -> Commit`. Preview and Validate never write Records, Relations, or Record Audit events. Commit only appends new Records; it does not update or upsert existing Records.

`GET /api/tables/:tableId/imports/template` creates a blank XLSX with a `数据填写` sheet containing the active field headers and a `字段说明` sheet containing field type, required status, importability, and usage notes. It never includes business records. Readonly, computed, attachment, and system-generated fields are marked as not importable and are ignored if they appear in an uploaded file.

An upload creates an in-memory `ImportSession` whose opaque 256-bit ID binds the current user, table, file digest, detected file type, server-owned path, expiry, and latest successful validation hash. Session state is intentionally ephemeral and has no business persistence table. Sessions expire after 30 minutes by default, are deleted on cancel or successful commit, and are cleaned on service shutdown and periodic expiry checks.

Uploaded bytes are written under `storage/tmp/imports` or `IMPORT_TMP_DIR` using a random UUID filename, directory mode `0700`, and file mode `0600`. The original filename is display metadata only: path separators and control characters are replaced, its length is capped at 255 characters, and it never participates in a storage path. Clients cannot submit a server path. The server checks the extension and allows only compatible spreadsheet MIME types (including browser `application/octet-stream` fallbacks); an unrelated MIME is rejected.

## File and parser safety

The accepted formats are `.xlsx` and `.csv`. The server checks extension and signature/text characteristics and caps the upload at 20 MB. XLSX parsing first inspects the ZIP container with `yauzl`: absolute paths, drive paths, backslashes, and `..` segments are rejected; entry count, per-entry size, and total uncompressed size are bounded before ExcelJS loads the workbook. The limits are 50 sheets, 10,000 data rows, 200 columns, 2,000,000 cells, and 10,000 characters per cell.

ExcelJS values are decoded as scalar text, number, boolean, or date values. Formula objects are marked and rejected during validation; cached results are ignored and formulas are never executed. Error cells are rejected. Merged cells are surfaced in Preview and rejected from Import because their row/column semantics are ambiguous.

CSV supports UTF-8, UTF-8 BOM, and GB18030. Encoding can be detected or selected explicitly. Comma, tab, and semicolon delimiters can be detected or selected. Parsing uses `@fast-csv/parse`, so quoted delimiters, escaped quotes, and embedded newlines retain CSV semantics. Formula-like CSV input remains plain text and is processed only by the destination field parser.

Preview returns all worksheet metadata, a selected sheet, detected CSV settings, a suggested Header Row, up to the first 100 raw rows, and exact-name mapping suggestions. Header Row may be 1-100. Auto mapping compares a normalized Header label with an active writable field name and never uses business aliases.

## Mapping and typed validation

Mappings identify source columns by zero-based column index, not by Header text. A source column and a target field may each appear at most once. Unmapped columns are ignored, except unsafe XLSX formula, merged, or error cells are still rejected so hidden content cannot bypass validation.

Writable targets are ordinary text, long text, number, currency, date, checkbox, single-select, multi-select, and Relation fields. Readonly fields and Formula/Lookup/Rollup/Attachment fields return `IMPORT_FIELD_NOT_WRITABLE`. Attachments exports Attachment filenames only; Import never creates Attachment metadata or links.

All nonblank rows are validated. Existing Records normalization enforces required, readonly, field config, and unique metadata. Number/currency values must be finite; dates become canonical values; checkbox accepts a bounded boolean vocabulary. Select labels resolve case-insensitively to existing active Option IDs. Import never creates Options.

Multi-select and multiple Relation labels use semicolon separators and preserve input order. Relation labels resolve against the active Target table Primary Field display. Missing, deleted, or ambiguous labels are rejected. A caller must be able to view every Relation Target table used by the mapping. Target fields and records are loaded in bounded batches per table, not queried per cell.

Validation returns total rows, blank rows, valid/error row counts, up to 200 structured errors, normalized samples, and `canCommit`. It checks duplicate unique values inside the file and conflicts with active database Records. The response is truncated only for display; the whole file is still validated.

## Validation hash and atomic commit

A successful Validate returns a SHA-256 `validationHash` bound to the session ID, file digest, owner, table, file type, sheet, Header Row, CSV settings, sorted mappings, and a fingerprint of active fields/options/config. Any change to these inputs makes the hash stale.

Commit requires the latest hash, re-reads the server-owned file, and re-runs the complete validation inside a Serializable PostgreSQL transaction. Dynamic unique fields acquire the existing transaction advisory locks in stable order. Records are prepared in memory and written with batched `createMany`; Relation edges are written in batches of 1,000. Record and summary Audit rows are in the same transaction.

If any row is invalid, the hash is stale, a unique value appears concurrently, or PostgreSQL reports a serialization/unique conflict, the entire transaction rolls back. The API returns `IMPORT_VALIDATION_FAILED`, `IMPORT_VALIDATION_STALE`, or `409 IMPORT_COMMIT_CONFLICT`. There is no partial Import and no success Audit for a failed transaction.

## Export planning and streaming

Export supports `table` and `current_view` scopes. Table scope uses all active fields and Records. Current View scope accepts an active saved View or a transient search/filter/sort/group query. The existing Views validator applies the same query rules used by the DataGrid. Explicit `fieldIds` define output order and must be unique active fields from the Source table. Saved View field order and hidden fields are honored when explicit fields are omitted.

The server rejects exports above 50,000 matching Records. It asks `RecordQueryService` for pages of 750 Records, materializes Formula/Relation/Lookup/Rollup results only for that page, and writes each page to an output stream. It never loads the full exported table into one Record array. Temporary export files use random names and are deleted after the HTTP response finishes or closes.

CSV uses UTF-8 BOM and CRLF. Every text cell beginning with spreadsheet control characters (`=`, `+`, `-`, `@`, tab, or carriage return, after leading spaces/tabs) is prefixed with an apostrophe. XLSX uses ExcelJS streaming string values; user strings are never assigned as formula objects. Headers and filenames are sanitized.

Exported values use field semantics: Select/Multi-select return labels, Relation returns ordered display labels, and computed fields return their current materialized values or `#ERROR!`. Before reading data, non-admin exports inspect Relation and Lookup/Rollup Relation dependencies. Missing Target view permission returns `EXPORT_FIELD_FORBIDDEN`; Target IDs, labels, formulas, counts, and aggregates are not inferred or exported.

## Audit and boundaries

A successful Import writes one normal `RECORD_CREATED` event per created Record plus one `IMPORT_COMMITTED` summary containing counts, format, table snapshot, and session ID. A successful Export writes one `TABLE_EXPORTED` summary containing format, scope, row count, View ID, and exported field IDs. Audit does not store raw files, complete row data, passwords, secrets, or session tokens.

Import and export adds no migration because the frozen schema already contains Records, Relations, Views, Options, permissions, and Audit logs. Uploaded files are not Attachments. Attachments owns Attachment upload/storage/download. Trash and audit owns Trash Restore and Audit administration, Business configuration owns business configuration, and Legacy migration owns legacy migration.
