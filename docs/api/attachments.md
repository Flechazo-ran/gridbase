# Attachments Attachment API

All endpoints require an authenticated Session and `mustChangePassword=false`. Read/download requires table `view` (or `edit`/`manage`) permission; upload, remove, and reorder require `edit` or above. Administrators have implicit access. Structure writes remain administrator-only.

## Upload

`POST /api/records/:recordId/fields/:fieldId/attachments`

Content type: `multipart/form-data`.

| Part | Required | Meaning |
| --- | --- | --- |
| `files` | yes | One to ten allowlisted files; each <= 20 MB; request content <= 50 MB |
| `version` | yes | Current Record optimistic version, integer >= 1 |

The response contains the new Record version and materialized attachment DTOs:

```json
{
  "recordId": "<uuid>",
  "version": 3,
  "attachments": {
    "<attachment-field-uuid>": [
      {"id":"<uuid>","name":"report.pdf","mimeType":"application/pdf","size":1024,"position":0,"createdAt":"...","available":true}
    ]
  }
}
```

`records.data` is unchanged for the attachment field. The server validates extension, MIME, signature, OpenXML package structure, text NUL safety, filename length, field `multiple/maxFiles`, `readonly`, permission, and Record version before committing metadata and links.

## Remove and reorder

`DELETE /api/records/:recordId/fields/:fieldId/attachments/:attachmentId?version=3`

Soft-deletes the Record link and returns the new version plus remaining active links. If no active link references the Attachment metadata, its `deleted_at` is also set; bytes remain on disk.

`PATCH /api/records/:recordId/fields/:fieldId/attachments/reorder`

```json
{"version":4,"attachmentIds":["<uuid-a>","<uuid-b>"]}
```

The IDs must be the complete active set for this Record/Field exactly once. Invalid, cross-field, unknown, or duplicate IDs return `ATTACHMENT_REORDER_INVALID`.

## Download

`GET /api/attachments/:attachmentId/download`

The server resolves the attachment through an active Record/Field/Table link, checks the caller's table view permission, verifies the private file path, and streams the bytes. Unknown IDs, guessed IDs, inaccessible tables, deleted links, deleted fields/tables, and missing files do not expose metadata or storage paths. Responses include `Content-Disposition: attachment`, `X-Content-Type-Options: nosniff`, `Cache-Control: private, no-store`, `Content-Security-Policy: sandbox`, and `Cross-Origin-Resource-Policy: same-origin`.

## Field configuration and read DTOs

`POST /api/tables/:tableId/fields` accepts `attachment` with only `multiple` and `maxFiles` configuration. `required=true`, `uniqueValue=true`, and selecting it as Primary Field return `INVALID_ATTACHMENT_CONFIG` or `INVALID_PRIMARY_FIELD_TYPE`. `PATCH /api/fields/:fieldId` permits `readonly` and a valid attachment config but never changes `fieldType`.

Record GET/list/query responses materialize attachment arrays ordered by position. Each item contains only `id`, display `name`, MIME, size, position, creation time, and `available`; `storagePath`, `storedName`, and `sha256` are never returned.

## Import, export, and error envelope

Import and export Import targets remain non-writable for attachment fields. Import and export Export includes ordered filenames only. It never embeds binary content, storage keys, or filesystem paths, and CSV formula-like filename cells are escaped by the export service.

Errors use the standard envelope:

```json
{"code":"RECORD_VERSION_CONFLICT","message":"Record 已被其他用户修改，请刷新后重试","details":{}}
```

Important codes include `ATTACHMENT_FIELD_INVALID`, `ATTACHMENT_NOT_FOUND`, `ATTACHMENT_FILE_MISSING`, `FILE_TYPE_NOT_ALLOWED`, `FILE_TYPE_MISMATCH`, `FILE_EMPTY`, `FILE_TOO_LARGE`, `FILE_COUNT_EXCEEDED`, `FILE_NAME_TOO_LONG`, `ATTACHMENT_LIMIT_EXCEEDED`, `READONLY_FIELD_WRITE`, `ATTACHMENT_REORDER_INVALID`, and `RECORD_VERSION_CONFLICT`.
