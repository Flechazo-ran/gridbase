# Views View and Query API

All endpoints use the common `{ code, message, details }` error envelope. Requests require an authenticated Session and `mustChangePassword=false`.

## Views

| Method | Endpoint | Permission | Behavior |
| --- | --- | --- | --- |
| GET | `/api/tables/:tableId/views` | admin or `requireView` | Active public Grid Views, ordered by position/created time/ID. |
| POST | `/api/tables/:tableId/views` | admin or `requireManage` | Transactionally creates a named `grid` View and its filter/sort/group definition. |
| GET | `/api/views/:viewId` | admin or `requireView` on its Table | Returns one active View. |
| PATCH | `/api/views/:viewId` | admin or `requireManage` on its Table | Full definition replacement for `name`, `config`, `filters`, `sorts`, and `groups`. |
| DELETE | `/api/views/:viewId` | admin or `requireManage` | Soft-deletes a View; the last active View is rejected with `CANNOT_DELETE_LAST_VIEW`. |
| PATCH | `/api/tables/:tableId/views/reorder` | admin or `requireManage` | Replaces the complete active View order transactionally. |

View names are case-insensitive unique among active Views in one Table; soft-deleted names may be reused. `config` defaults to:

```json
{"filterConjunction":"all","hiddenFieldIds":[],"fieldOrder":[],"columnWidths":{},"frozenFieldIds":[]}
```

`fieldOrder` is partial. `hiddenFieldIds`, `fieldOrder`, `frozenFieldIds`, and `columnWidths` must reference active Fields of the same Table. Widths are integer pixels from 80 through 600, and frozen IDs must be a visible effective-order prefix.

## Server-side Record query

`POST /api/tables/:tableId/records/query` requires admin or `requireView(tableId)`:

```json
{
  "search": "",
  "filterConjunction": "all",
  "filters": [{"fieldId":"<uuid>","operator":"contains","value":"待处理"}],
  "sorts": [{"fieldId":"<uuid>","direction":"asc"}],
  "groups": [{"fieldId":"<uuid>","direction":"asc"}],
  "limit": 200,
  "offset": 0
}
```

`search` is trimmed and limited to 200 characters. Filters, sorts, groups are limited to 20/5/2. Sort and group fields cannot repeat or overlap; filters may repeat a Field. `all` means AND and `any` means OR, with search always ANDed with the filter expression. The response is the existing `{ items, total, limit, offset }` Record list shape and remains server-paginated.

Filter operators are allow-listed by Field type: text/long text (`equals`, `not_equals`, `contains`, `not_contains`, `is_empty`, `is_not_empty`), number/currency comparisons plus empty checks, date comparisons plus empty checks, checkbox (`is_true`, `is_false`), single select (`is`, `is_not`, empty checks), multi-select and relation (`contains_any`, `contains_all`, `contains_none`, empty checks). Sort and group type support is intentionally narrower; unsupported types return `SORT_FIELD_TYPE_NOT_SUPPORTED` or `GROUP_FIELD_TYPE_NOT_SUPPORTED`. Unsupported filters return `FILTER_FIELD_TYPE_NOT_SUPPORTED`.

Relation filters require target Table view access and otherwise return `RELATION_TARGET_FORBIDDEN`, including the valueless `is_empty` and `is_not_empty` operators. If target access is missing, View GET responses omit the Relation filter's target value while retaining its Field/operator; neither View responses nor Query errors expose target Record IDs or labels. Saved Option/target Record IDs may refer to soft-deleted historical values when the caller still has target Table access, but new UI pickers only expose active values.

For a saved Relation filter, `GET /api/fields/:fieldId/relation-options` accepts up to 100 repeated `includeRecordIds` query values. The normal `items` page remains active-only; `selectedItems` separately returns permission-checked current selections, including `isDeleted=true` historical targets, so the UI can display `已删除记录：<label>` without making deleted targets selectable for new filters.

## Errors and deletion

Common Views errors include `TABLE_NOT_FOUND`, `VIEW_NOT_FOUND`, `VIEW_NAME_ALREADY_EXISTS`, `INVALID_VIEW_CONFIG`, `INVALID_QUERY_CONFIGURATION`, `INVALID_FILTER`, `INVALID_SORT`, `INVALID_GROUP`, `FILTER_FIELD_TYPE_NOT_SUPPORTED`, `SORT_FIELD_TYPE_NOT_SUPPORTED`, `GROUP_FIELD_TYPE_NOT_SUPPORTED`, `RELATION_TARGET_FORBIDDEN`, `INVALID_REORDER_PAYLOAD`, and `CANNOT_DELETE_LAST_VIEW`. Table/Field/View deletion remains soft delete; View definition rows and historical audit data are retained.
