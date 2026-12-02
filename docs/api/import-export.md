# Import and export Import/Export API

All endpoints require an authenticated Session and `mustChangePassword=false`. Import and Export require effective table permission `manage`; administrators are implicitly allowed. `view` and `edit` receive `403 FORBIDDEN`.

## Import Preview

`POST /api/tables/:tableId/imports/preview`

Content type: `multipart/form-data`.

| Part | Required | Meaning |
| --- | --- | --- |
| `file` | yes | `.xlsx` or `.csv`, maximum 20 MB; extension, compatible MIME, and file signature/text are checked |
| `encoding` | no | `auto`, `utf-8`, or `gb18030` |
| `delimiter` | no | `auto`, `comma`, `tab`, or `semicolon` |
| `sheetName` | no | XLSX worksheet selected for Preview |

Preview returns HTTP 200 and does not write business data:

```json
{
  "importSessionId": "opaque-session-id",
  "file": {
    "originalFilename": "records.csv",
    "fileType": "csv",
    "size": 1024,
    "sha256": "..."
  },
  "sheets": [
    {"name":"CSV","rowCount":3,"columnCount":4,"state":"visible"}
  ],
  "selectedSheet": "CSV",
  "suggestedHeaderRow": 1,
  "detectedEncoding": "utf-8",
  "detectedDelimiter": "comma",
  "previewRows": [["名称","数量"],["A","10"]],
  "mappingSuggestions": [
    {"sourceColumnIndex":0,"header":"名称","targetFieldId":"<uuid>"}
  ],
  "expiresAt": "2026-08-10T08:30:00.000Z"
}
```

Preview may return at most the first 100 rows. `sheets` describes every XLSX sheet. The Import Session and temporary file are owned by the current user and table.

## Validate Import

`POST /api/tables/:tableId/imports/:importSessionId/validate`

```json
{
  "sheetName": "数据",
  "headerRow": 1,
  "encoding": "utf-8",
  "delimiter": "comma",
  "mappings": [
    {"sourceColumnIndex":0,"targetFieldId":"<name-field-uuid>"},
    {"sourceColumnIndex":1,"targetFieldId":"<number-field-uuid>"}
  ]
}
```

`sheetName` is relevant to XLSX. `encoding` and `delimiter` are relevant to CSV. Header Row is 1-100. Source indexes are zero-based. Duplicate source or target mappings are rejected; a column can be left unmapped to ignore it.

The server validates every data row without creating Records, Relations, or Audit events:

```json
{
  "rowCount": 100,
  "blankRows": 2,
  "dataRows": 98,
  "validRows": 97,
  "errorRows": 1,
  "errorCount": 1,
  "warningsCount": 0,
  "canCommit": false,
  "sampleNormalizedRows": [],
  "errors": [
    {
      "rowNumber": 12,
      "sourceColumnIndex": 1,
      "header": "数量",
      "targetFieldId": "<uuid>",
      "targetFieldName": "数量",
      "code": "FIELD_VALIDATION_ERROR",
      "message": "数值格式不合法"
    }
  ],
  "errorsTruncated": false,
  "validationHash": null
}
```

At most 200 errors are returned, but validation always covers the full file. `validationHash` is non-null only when `canCommit=true`.

## Commit Import

`POST /api/tables/:tableId/imports/:importSessionId/commit`

The request repeats the validated sheet/Header/CSV settings/mappings and adds the latest hash:

```json
{
  "sheetName": "数据",
  "headerRow": 1,
  "mappings": [
    {"sourceColumnIndex":0,"targetFieldId":"<uuid>"}
  ],
  "validationHash": "<sha256>"
}
```

Success returns HTTP 200:

```json
{"importSessionId":"opaque-session-id","createdCount":98}
```

Commit revalidates inside one Serializable transaction and only appends Records. It never upserts. Records, Relation edges, per-Record Audit events, and the Import summary either all commit or all roll back. The session and temporary file are removed after success.

## Cancel Import

`DELETE /api/tables/:tableId/imports/:importSessionId`

The caller must still hold `manage` permission, and only the Session owner can cancel it. Success returns:

```json
{"success":true}
```

Cancellation deletes the ephemeral session and temporary file. Expired sessions return `410 IMPORT_SESSION_EXPIRED`; unknown sessions return `404 IMPORT_SESSION_NOT_FOUND`; another user or table returns `403 IMPORT_SESSION_FORBIDDEN`.

## Export

`POST /api/tables/:tableId/exports`

All active Records and fields:

```json
{"format":"xlsx","scope":"table"}
```

Saved/current View with selected output fields:

```json
{
  "format": "csv",
  "scope": "current_view",
  "viewId": "<view-uuid>",
  "fieldIds": ["<field-uuid-a>","<field-uuid-b>"]
}
```

Transient DataGrid query:

```json
{
  "format": "xlsx",
  "scope": "current_view",
  "query": {
    "search": "alpha",
    "filterConjunction": "all",
    "filters": [],
    "sorts": [{"fieldId":"<uuid>","direction":"asc"}],
    "groups": []
  },
  "fieldIds": ["<field-uuid>"]
}
```

`format` is `xlsx` or `csv`; `scope` is `table` or `current_view`. Table scope rejects `viewId` and `query`. Current View requires a valid saved View or transient query. `fieldIds`, when supplied, is the exact visible field order and must contain distinct active fields from the Source table.

The response is an attachment with one of:

- `application/vnd.openxmlformats-officedocument.spreadsheetml.sheet`;
- `text/csv; charset=utf-8` with UTF-8 BOM.

`Content-Disposition` contains a sanitized UTF-8 filename and `X-Export-Row-Count` contains the matched Record count. The server queries at most 750 Records per page and streams them to a temporary artifact before streaming the HTTP response. More than 50,000 matching Records returns `EXPORT_ROW_LIMIT_EXCEEDED`.

CSV text that could execute as a spreadsheet formula is prefixed with an apostrophe. XLSX user text is stored as string values, never formula objects. Relation, Formula, Lookup, and Rollup values are materialized with current permissions. A non-admin without view access to a required Target table receives `403 EXPORT_FIELD_FORBIDDEN`; no target-derived value or count is exported.

## Import field rules

- text and long text accept scalar values as text;
- number and currency require finite numeric values;
- date uses the destination field's canonical date rules;
- checkbox accepts booleans, `1/0`, `true/false`, `是/否`, `✓`, or `☑`;
- single-select resolves one existing active Option label;
- multi-select resolves semicolon-separated existing active Option labels;
- Relation resolves semicolon-separated active Target Primary labels and rejects ambiguity;
- readonly, Formula, Lookup, Rollup, and Attachment fields are not writable. After Attachments, Attachment export remains filename-only; Import never creates Attachment metadata or links.

Import never creates Options or Relation Target Records. XLSX formula, error, and merged cells are rejected. Formula-like CSV text remains text.

## Error envelope and codes

All JSON errors use:

```json
{"code":"IMPORT_VALIDATION_FAILED","message":"导入数据校验未通过","details":{}}
```

Important Import codes include:

- `IMPORT_FILE_INVALID`, `IMPORT_FILE_TYPE_NOT_ALLOWED`, `IMPORT_FILE_TOO_LARGE`;
- `IMPORT_ARCHIVE_INVALID`, `IMPORT_ARCHIVE_TOO_LARGE`;
- `IMPORT_ROW_LIMIT_EXCEEDED`, `IMPORT_COLUMN_LIMIT_EXCEEDED`, `IMPORT_CELL_TOO_LARGE`, `IMPORT_FILE_TOO_COMPLEX`;
- `IMPORT_ENCODING_ERROR`, `IMPORT_SHEET_NOT_FOUND`, `IMPORT_HEADER_ROW_INVALID`;
- `IMPORT_MAPPING_INVALID`, `IMPORT_FIELD_NOT_WRITABLE`;
- `IMPORT_FORMULA_CELL_NOT_SUPPORTED`, `IMPORT_MERGED_CELL_NOT_SUPPORTED`, `IMPORT_CELL_ERROR`;
- `REQUIRED_FIELD_MISSING`, `UNIQUE_FIELD_CONFLICT`, `FIELD_OPTION_NOT_FOUND`;
- `RELATION_TARGET_NOT_FOUND`, `RELATION_TARGET_AMBIGUOUS`, `RELATION_TARGET_FORBIDDEN`;
- `IMPORT_VALIDATION_FAILED`, `IMPORT_VALIDATION_STALE`, `IMPORT_COMMIT_CONFLICT`;
- `IMPORT_SESSION_NOT_FOUND`, `IMPORT_SESSION_EXPIRED`, `IMPORT_SESSION_FORBIDDEN`.

Important Export codes include `EXPORT_QUERY_INVALID`, `EXPORT_FIELDS_INVALID`, `EXPORT_ROW_LIMIT_EXCEEDED`, `EXPORT_FIELD_FORBIDDEN`, `VIEW_NOT_FOUND`, and `TABLE_NOT_FOUND`.

Prisma errors, SQLSTATE values, server paths, and stack traces are never part of the API contract.
