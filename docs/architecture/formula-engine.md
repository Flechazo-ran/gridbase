# Formulas: Safe Formula Engine

Formulas adds computed Formula fields without creating physical PostgreSQL tables or persisting computed values in `records.data`.

## Safe DSL

Formula text is tokenized, parsed into an AST, statically type-checked, and evaluated by the workspace package `packages/formula-engine`. The engine never calls `eval`, `new Function`, a JavaScript interpreter, or dynamic SQL. Supported operators are arithmetic (`+ - * / %`), comparisons, boolean `AND`/`OR`/`NOT`, concatenation (`&`), and parentheses. Supported functions are `IF`, `COALESCE`, `ROUND`, `ABS`, `MIN`, `MAX`, `LEN`, `LOWER`, `UPPER`, and `CONCAT`.

Field references use `FIELD("<field UUID>")`. The UUID is the stable dependency key, so renaming a field does not change a formula. References are limited to active fields in the same table. Self references and dependency cycles are rejected before metadata is written.

The engine enforces bounded expression length, token count, nesting depth, argument count, reference count, evaluation steps, and result string length. `NULL` is a first-class value. Boolean operators, `IF`, and `COALESCE` short-circuit unused branches.

## Formula Metadata

Formula fields use config containing `expression`, `resultType`, and optional date settings. Formulas result types are `text`, `number`, `currency`, `date`, and `checkbox`. Formula fields are always read-only and cannot be `required` or `uniqueValue`. The five deferred field types (`attachment`, `lookup`, `rollup`, plus relation-dependent cross-table formulas) are not accepted by the Formula API.

The existing field metadata schema already supports `field_type = formula`, JSON config, soft deletion, and dependency foreign keys, so Formulas requires no new database migration. Formula field creation, updates, primary-field selection, and dependency deletion checks are transactional and audited.

## Evaluation and Records

Formula expressions are compiled once for each response page and evaluated in topological dependency order for only the records in that page. Source values are read from field UUID keys in `records.data`; select values resolve to their active or historical option label. Computed values are merged into response DTOs and are never written back to `records.data`.

Runtime failures are isolated per formula and per record. The value is `null` and the DTO carries `formulaErrors` with a stable error code/message; one bad record does not fail the entire page. Direct create, update, cell, and batch writes to formula fields are rejected with `FIELD_TYPE_NOT_WRITABLE`.

## API and View Boundary

`POST /api/tables/:tableId/formulas/validate` is an administrator-only metadata validation endpoint. Formula reads follow the table permission model. Formula fields can be shown in View layouts, but Formulas deliberately excludes them from View filter, sort, and group query predicates; query-engine support is deferred until the formula semantics are expanded.

Required/readonly/unique-value enforcement for ordinary fields remains the Records Record Engine responsibility. Formula-specific metadata is enforced now, while cross-table relation formulas, lookup/rollup, and other computed features remain future work.
