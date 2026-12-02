# Computed fields Lookup and Rollup API

Computed fields extends the existing Field and Record APIs. It does not add a separate endpoint that stores computed values. Every endpoint requires an authenticated Session and `mustChangePassword=false`; schema writes remain administrator-only.

## Create and update fields

`POST /api/tables/:tableId/fields` now accepts `lookup` and `rollup`. `PATCH /api/fields/:fieldId` can update an existing computed field's name and valid config, but cannot change its field type.

Lookup request:

```json
{
  "name": "目标名称",
  "fieldType": "lookup",
  "readonly": true,
  "required": false,
  "uniqueValue": false,
  "config": {
    "relationFieldId": "<source relation field uuid>",
    "targetFieldId": "<target field uuid>"
  }
}
```

Rollup `count` request:

```json
{
  "name": "关联数量",
  "fieldType": "rollup",
  "config": {
    "relationFieldId": "<source relation field uuid>",
    "aggregation": "count"
  }
}
```

Other Rollup request:

```json
{
  "name": "金额合计",
  "fieldType": "rollup",
  "config": {
    "relationFieldId": "<source relation field uuid>",
    "targetFieldId": "<target field uuid>",
    "aggregation": "sum"
  }
}
```

Configs are strict objects. Lookup accepts only `relationFieldId` and `targetFieldId`. Rollup accepts only `relationFieldId`, `targetFieldId`, and `aggregation`; `count` must omit `targetFieldId`, and every other aggregation requires it. Unknown keys, malformed UUIDs, deleted/cross-table fields, and incompatible target types are rejected.

Computed fields are normalized to `readonly=true`, `required=false`, and `uniqueValue=false`. Explicit requests for writable, required, or unique computed fields are rejected. They cannot be selected as the primary field. `attachment` remains unavailable.

## Target and aggregation matrix

Lookup target fields may be text, long text, number, currency, date, checkbox, single select, or Formula. Formula's declared result type controls the effective Lookup type.

| Aggregation | Target requirement |
| --- | --- |
| `count` | no target field |
| `count_non_empty` | any Lookup-compatible scalar target |
| `sum` | number/currency or Formula result number/currency |
| `average` | number/currency or Formula result number/currency |
| `min` / `max` | number/currency/date or matching Formula result |

The response Field DTO includes derived metadata:

```json
{
  "id": "<field uuid>",
  "fieldType": "rollup",
  "readonly": true,
  "config": {
    "relationFieldId": "<uuid>",
    "targetFieldId": "<uuid>",
    "aggregation": "sum"
  },
  "computedMeta": {
    "kind": "rollup",
    "accessible": true,
    "resultType": "currency",
    "aggregation": "sum",
    "targetFieldName": "金额",
    "currency": "CNY",
    "precision": 2
  }
}
```

For a non-admin caller without Target table view permission, the same Field returns `config: {}` and `computedMeta: { "kind":"rollup", "accessible":false }`. Relation/Target UUIDs and target names are not exposed.

## Record responses

These existing endpoints materialize Lookup/Rollup values:

- `GET /api/records/:recordId`
- `GET /api/tables/:tableId/records`
- `POST /api/tables/:tableId/records/query`
- responses from successful Record writes

Single Relation Lookup returns a scalar or `null`. Multiple Relation Lookup returns an ordered array with `null` placeholders for blank or soft-deleted targets. Single-select targets return labels. Rollup returns a scalar number, currency number, or canonical date string according to the derived result metadata.

Example:

```json
{
  "id": "<source record uuid>",
  "data": {
    "<lookup field uuid>": ["Alpha", null, "Gamma"],
    "<count field uuid>": 2,
    "<sum field uuid>": 125.5
  },
  "computedAccess": {
    "<lookup field uuid>": true,
    "<count field uuid>": true,
    "<sum field uuid>": true
  }
}
```

When Target permission is absent, values are `null` and access is false, including `count`:

```json
{
  "data": {
    "<lookup field uuid>": null,
    "<count field uuid>": null
  },
  "computedAccess": {
    "<lookup field uuid>": false,
    "<count field uuid>": false
  }
}
```

The response never includes Target IDs, values, labels, Formula results, or aggregate counts for inaccessible Target tables.

## Runtime errors

A runtime failure is isolated to one Record and computed field. The HTTP response stays successful, the value is `null`, and `computedErrors` identifies the cell:

```json
{
  "data": { "<lookup field uuid>": null },
  "computedErrors": {
    "<lookup field uuid>": {
      "kind": "lookup",
      "code": "COMPUTED_TARGET_FORMULA_ERROR",
      "message": "目标公式计算失败"
    }
  }
}
```

Stable runtime codes include invalid historical config, missing Relation/Target fields, invalid value types, and Target Formula failure. Internal stack traces, Prisma errors, and SQLSTATE values are not returned.

## Write protection and versions

Lookup/Rollup keys are rejected with `FIELD_TYPE_NOT_WRITABLE` by all Record write routes:

- `POST /api/tables/:tableId/records`
- `PATCH /api/records/:recordId`
- `PATCH /api/records/:recordId/cells/:fieldId`
- `POST /api/tables/:tableId/records/batch-write`

Target Record changes are reflected on the next read and do not change the Source Record version. Updating the Relation field increments the Source version exactly once. Computation adds no version update and no Source Record Audit event.

## Deleted data and dependencies

Soft-deleted Target Records remain in Relation display history but are excluded from Lookup/Rollup. A multiple Lookup preserves a `null` placeholder; Rollup excludes the target from counts and aggregations. Soft-deleted Options still provide historical single-select labels when the Option row exists.

Deleting a Relation or Target field used by an active Lookup/Rollup returns `409 FIELD_IN_USE`. Incompatible Formula result-type changes return `409 COMPUTED_DEPENDENCY_INCOMPATIBLE`. Deleting the dependent computed fields releases these guards.

## Metadata errors

Field configuration can return:

- `INVALID_LOOKUP_CONFIG`
- `INVALID_ROLLUP_CONFIG`
- `LOOKUP_TARGET_TYPE_NOT_SUPPORTED`
- `ROLLUP_TARGET_TYPE_NOT_SUPPORTED`
- `INVALID_PRIMARY_FIELD_TYPE`
- `FIELD_TYPE_NOT_AVAILABLE` for attachment
- `FIELD_IN_USE`
- `COMPUTED_DEPENDENCY_INCOMPATIBLE`

All errors use the common envelope:

```json
{"code":"INVALID_LOOKUP_CONFIG","message":"Lookup 字段配置不合法","details":{}}
```

## Persistence and View boundary

Lookup/Rollup results do not enter `records.data`, `record_relations`, Audit metadata, or a computed-value table. `record_relations` remains the only authority for Relation edges.

Computed fields are valid View layout fields for order, hidden state, width, and frozen columns. They are rejected from Views server-side Filter, Sort, and Group definitions. No client-side full-table workaround is provided.
