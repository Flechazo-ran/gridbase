# Attachments: Attachment Field and Secure File Storage

Attachments adds the `attachment` field type and normalized attachment links. It does not create PostgreSQL tables from user input and never stores binary data in PostgreSQL.

## Metadata and configuration

`attachment` is the thirteenth database-supported field type. Its strict Attachments configuration is:

```json
{"multiple": true, "maxFiles": 10}
```

`multiple=false` requires `maxFiles=1`; `maxFiles` is an integer from 1 through 10. Attachment fields cannot be `required`, `uniqueValue`, or a Primary Field. `readonly` is supported and enforced for every mutation endpoint, including administrators. Attachment fields are excluded from Record value validation, DataGrid editing, View Filter/Sort/Group, Formula targets, Lookup/Rollup targets, and Import mappings.

## Storage boundary

`attachments` stores filename, MIME, size, digest, generated stored name, and a relative sharded storage key. `record_attachments` stores the Record/Field/Attachment link, position, and soft-delete timestamp. The authoritative attachment value is materialized into response DTOs; the attachment field ID is never written to `records.data`.

The default root is `FILE_STORAGE_ROOT` or repository-level `storage/attachments`. The root is private, created with mode `0700`, and files are mode `0600`. Multer temporary files live in a private `.tmp` directory. Server-generated UUIDs are the only storage path components; original filenames are display metadata and are sanitized for download headers and export output. Path traversal, absolute keys, NUL bytes, and symlink components are rejected.

Downloads use a Node stream and set `Content-Disposition: attachment`, `X-Content-Type-Options: nosniff`, `Cache-Control: private, no-store`, a restrictive sandbox CSP, and same-origin resource policy. Every download rechecks the active Record, Field, Table, and effective table permission. Unknown or inaccessible attachment IDs return the same `ATTACHMENT_NOT_FOUND` contract.

## Validation and mutation

Allowed uploads include PDF, common images, text/CSV/JSON/XML/Markdown, Office documents, and ZIP. The server checks extension, supplied MIME, file signature, text NUL safety, and OpenXML package structure. HTML, SVG, scripts, executables, empty files, mismatched signatures, and files over 20 MB are rejected. A request may contain at most 10 files and 50 MB of file content.

Upload, remove, and reorder all require `version`. Each successful operation increments the Record version in a Serializable transaction and writes an attachment audit event. A serialization conflict returns `409 RECORD_VERSION_CONFLICT`; temporary and already-materialized files are cleaned on every failed operation. Upload is allowed for `edit`, `manage`, and `admin`; `view` and `none` receive `403` for mutations.

Reorder is a complete replacement of the active link order. Remove soft-deletes the link and soft-deletes Attachment metadata only when no active link remains. Bytes are intentionally retained after Record, Field, Table, link, and metadata soft delete.

## Record materialization and clients

Record GET, list, and query endpoints materialize only the requested page's active attachment links, ordered by `position`, `createdAt`, and ID. Missing bytes are represented as `available=false` without exposing a server path. The DataGrid renders filenames and missing-file state, downloads through the authorized endpoint, and never offers a cell editor or clipboard write. The Record Drawer handles upload, remove, reorder, readonly state, and version conflict recovery after a Record exists.

## Scope boundaries

`required`, `readonly`, and `uniqueValue` remain metadata constraints for attachment fields in Attachments; the Record Engine owns ordinary field-value enforcement and attachment binary lifecycle is separate from `records.data`. Import never creates attachments. Export emits ordered filenames only, never binary data, storage keys, or paths. Trash restore, retention policy, physical purge, and Audit administration belong to Trash and audit. Antivirus scanning is not implemented in V1.
