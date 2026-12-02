# Formulas Formula API

Formula fields are computed metadata. They are evaluated when records are read and are not persisted as cell values.

## Validation

`POST /api/tables/:tableId/formulas/validate`

Admin only; the table must be active and the caller must have completed the password-change flow.

Request:

```json
{
  "fieldId": "<optional existing formula field UUID>",
  "config": {
    "expression": "ROUND(FIELD(\"<field UUID>\") * 1.2, 2)",
    "resultType": "currency",
    "currency": "CNY",
    "precision": 2
  }
}
```

The response reports normalized config, referenced field IDs, and inferred dependencies. `fieldId` is required only when validating an update and must identify a formula field in the same table.

## Formula Fields

Use the existing field endpoints to create/update formula metadata:

- `POST /api/tables/:tableId/fields`
- `PATCH /api/fields/:fieldId`
- `DELETE /api/fields/:fieldId`

The create payload uses `fieldType: "formula"` and a `config` containing `expression` and `resultType`. Formula fields are forced read-only; `required` and `uniqueValue` are rejected. Field type is immutable after creation. Formula dependencies must be active same-table fields, and self/cyclic references are rejected.

## Record Responses

The existing record endpoints return computed formula values in the response DTO under their field UUIDs. They also return `formulaErrors` when a formula cannot be evaluated for a particular record. Values are computed per page and are never stored in `records.data`.

Direct writes to formula fields through record create, record update, single-cell update, or batch write return `FIELD_TYPE_NOT_WRITABLE`.

## DSL

Supported literals are numbers, strings, `TRUE`, `FALSE`, and `NULL`. Supported functions are `IF`, `COALESCE`, `ROUND`, `ABS`, `MIN`, `MAX`, `LEN`, `LOWER`, `UPPER`, and `CONCAT`; references use `FIELD("<UUID>")`. The parser and evaluator enforce complexity/result limits and do not execute JavaScript.

## Errors

Common validation errors are `INVALID_FORMULA_CONFIG`, `FORMULA_PARSE_ERROR`, `FORMULA_TYPE_ERROR`, `FORMULA_FIELD_NOT_FOUND`, `FORMULA_FIELD_NOT_IN_TABLE`, `FORMULA_SELF_REFERENCE`, `FORMULA_CYCLE_DETECTED`, and `FIELD_TYPE_NOT_WRITABLE`. Responses use the standard `{ code, message, details }` error shape.

Formula fields are readable through permission-aware Table/Field APIs. They are allowed in View layouts but are not accepted as View filter, sort, or group operands in Formulas. Cross-table relation formulas, lookup, rollup, and persistence/search indexing are deferred to future work.
