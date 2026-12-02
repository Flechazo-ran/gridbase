# Computed fields: Lookup, Rollup, and Cross-table Computed Fields

Computed fields adds relation-based Lookup and Rollup fields to the metadata engine. Both are computed fields: definitions live in `data_fields.config`, while values are materialized for the current Record response and are never persisted in `records.data` or a separate computed-value table.

## Field definitions

A Lookup config contains exactly a source-table Relation field and an active field in that Relation's target table:

```json
{"relationFieldId":"<uuid>","targetFieldId":"<uuid>"}
```

A Rollup config contains the Relation field, one frozen aggregation, and a target field except for `count`:

```json
{"relationFieldId":"<uuid>","aggregation":"count"}
```

```json
{"relationFieldId":"<uuid>","targetFieldId":"<uuid>","aggregation":"sum"}
```

Lookup and Rollup fields are always `readonly=true`, `required=false`, and `uniqueValue=false`. They cannot be primary fields and every Record write path rejects them with `FIELD_TYPE_NOT_WRITABLE`. Computed fields makes all V1 field types except `attachment` creatable.

## Target matrix and results

Lookup supports scalar target types `text`, `long_text`, `number`, `currency`, `date`, `checkbox`, `single_select`, and `formula`. A single Relation returns a scalar or `null`; a multiple Relation returns an ordered array whose positions follow `record_relations.position`. Blank and deleted targets remain `null` placeholders in that array. Single-select values materialize as labels, including the historical label of a soft-deleted Option.

Rollup supports:

| Aggregation | Compatible target | Empty result | Result type |
| --- | --- | --- | --- |
| `count` | no target field | `0` | number, precision 0 |
| `count_non_empty` | any Lookup-compatible scalar | `0` | number, precision 0 |
| `sum` | number/currency or numeric Formula | `0` | target numeric type |
| `average` | number/currency or numeric Formula | `null` | target numeric type |
| `min` / `max` | number/currency/date or compatible Formula | `null` | target semantic type |

Blank values are ignored. Checkbox `false` is nonblank. Numeric aggregation never coerces strings. Dates compare canonical date/time values rather than localized display strings. Result formatting metadata is derived from the target field; administrators do not configure a second result type.

Lookup cannot target multi-select, Relation, Lookup, Rollup, or attachment. Rollup cannot target those collection/future fields and also applies the aggregation-specific numeric/date matrix. This prevents nested collection graphs and arbitrary Lookup-to-Lookup or Rollup-to-Rollup cascades.

## Materialization pipeline

`RecordsService` first reads the already paginated Source Records. It then materializes Relation display, same-table Formula values, and cross-table computed values. `ComputedFieldsService`:

1. resolves active Lookup/Rollup descriptors from the page's field metadata;
2. checks Target table permission once per distinct Target table;
3. fetches active Relation edges for all Source Record IDs and Relation field IDs in one batch;
4. de-duplicates Target Record IDs and fetches those Records once;
5. fetches active Target fields once for all required Target tables;
6. compiles and evaluates Target Formula fields once per Target table and Target Record;
7. materializes each Source cell in memory from those bounded request-local maps.

The Source query remains server-paginated with a maximum page size of 200. The service neither loads the entire Source table nor issues a Target query per Source Record or computed field. Shared Target Records are fetched and Formula-evaluated once per request. No cross-request cache or Redis is introduced.

Target Formula evaluation reuses the Formulas `FormulaEvaluationService`. A Formula error produces a Lookup/Rollup runtime error; it is never coerced to zero, blank text, or false. Formula definitions still cannot reference Lookup/Rollup fields, so Computed fields does not create a cross-table Formula graph.

## Permissions and deleted targets

A caller must be able to view both Source and Target tables. Administrators have implicit access. When Target access is missing, `ComputedFieldsService` does not fetch edges, Target IDs, Records, values, labels, Formula results, or aggregates for that Target table. The Record DTO sets the computed value to `null` and `computedAccess[fieldId]=false`; the Field DTO returns an empty config and only `{ kind, accessible:false }` metadata. This also redacts `count`, preventing aggregate side channels.

Permission is checked on every request, so revocation affects the next list, query, detail, Grid, Drawer, and clipboard response. Browser state is replaced by the fresh response and does not preserve an authoritative computed cache.

Soft-deleted Target Records remain in Relation history but are excluded from current Lookup/Rollup calculation. A single Lookup becomes `null`; a multiple Lookup keeps a `null` placeholder at the deleted edge position. Rollup excludes the deleted target from both counts and aggregations. Target mutation or deletion does not mutate or version the Source Record.

## Errors and versions

Runtime failures are isolated per Source Record and computed field. The response value is `null` and `computedErrors[fieldId]` contains a stable `{ kind, code, message }`. One bad target or historical config does not turn a Record page into HTTP 500.

Target updates increment only the Target Record version. The next Source read recomputes the value while leaving the Source version unchanged. A Relation mutation is a Source Record mutation and increments its version exactly once; computing the resulting Lookup/Rollup values does not increment it again. Computed reads do not create Audit entries or Source Record write events.

## Dependency safety

`FieldDependencyService` treats both `relationFieldId` and `targetFieldId` as semantic dependencies, including cross-table references. Deleting an in-use Relation or Target field returns `FIELD_IN_USE` with computed field IDs, source table IDs, and dependency types. Deleting the Lookup/Rollup field releases that dependency.

Formula result-type changes are validated against active computed dependents in the same transaction. A change remains valid when every dependent Lookup/Rollup still accepts the new semantic type; an incompatible Rollup change returns `COMPUTED_DEPENDENCY_INCOMPATIBLE` and rolls back the Formula update and Audit write. Deleting a computed field also uses the existing View layout-pruning transaction.

## DataGrid and scope boundary

The renderer registry formats scalar and ordered-array Lookup values and Rollup numbers, currency, dates, and checkboxes. Redacted cells show `无权查看`; runtime failures show `#ERROR!`. Record detail and create Drawers preserve the same read-only boundary. Clipboard copy emits canonical scalar/ordered values, while paste into Lookup/Rollup is rejected.

Computed fields participate in View field order, hidden fields, width, and frozen-column layout. They remain unavailable to server-side Filter, Sort, and Group. The client does not load the full dataset to emulate those operations.

Import and export owns Excel/CSV import and export. Attachments owns attachments. Automatic reverse relations, computed Filter/Sort/Group, personal View permissions, arbitrary aggregation expressions, and multi-level Lookup/Rollup chains remain outside Computed fields.
