# Business configuration Customer Contract and Standard Participation API

All endpoints require the Session Cookie and completed initial password change. The client never supplies a Table ID or Field ID.

## Configuration Status

`GET /api/business/customer-contract-standard/configuration/status`

Returns `status`, read-only drift `differences`, `canUse` and `canApply`. `canUse` requires a valid configuration plus the workflow permission pair. An administrator can inspect invalid configuration and receives `canApply=true`.

## Apply Configuration

`POST /api/business/customer-contract-standard/configuration/apply`

Administrator only. It explicitly applies the manifest through generic metadata services. Fully matching configuration is a no-op PASS. Same-name drift returns `409 BUSINESS_CONFIGURATION_CONFLICT`; the endpoint never deletes existing metadata or Records.

CLI equivalents are:

```bash
pnpm business:ccs:apply
pnpm business:ccs:verify
```

## Participant Preview

`POST /api/business/customer-contract-standard/participants/preview`

```json
{
  "standardName": "标准A",
  "rawParticipantsText": "测试单位A、测试单位B、测试单位X"
}
```

The response contains `normalizedStandardName`, a validation `previewToken`, and ordered participants with `existing`, `matchedContracts`, and `matchedContractAmount`. Preview performs zero writes.

## Participant Commit

`POST /api/business/customer-contract-standard/participants/commit`

```json
{
  "standardName": "标准A",
  "rawParticipantsText": "测试单位A、测试单位B、测试单位X",
  "previewToken": "64-character SHA-256 token"
}
```

Commit reparses and validates the request, obtains a standard-scoped transaction lock, rechecks active duplicates, reloads active contracts, writes all Records/Relations/Audit in one transaction and returns `createdCount`. One invalid or existing participant rolls back the complete batch.

## Rematch Contracts

`POST /api/business/customer-contract-standard/participants/rematch`

Rematch by standard:

```json
{ "standardName": "标准B" }
```

Or rematch selected Records with optimistic versions:

```json
{
  "records": [{ "id": "participant-record-uuid", "version": 3 }]
}
```

At least one selector is required. The service rebuilds only `关联合同`. Stale versions return `409 RECORD_VERSION_CONFLICT`. Multiple exact contract matches are all retained in deterministic signed-date/Record-ID order.

## Permissions

Administrators pass implicitly. Non-admin workflow calls require `edit` on `标准参编情况表` and `view` on `客户合同信息表`. A Viewer receives `403 FORBIDDEN`. Relation target permission failures continue to use the generic Relation permission contract.

## Limits and Errors

`standardName` is capped at 500 characters, raw paste at 50,000 characters, parsed participants at 500 and selected Rematch Records at 1,000.

- `BUSINESS_CONFIGURATION_INVALID`
- `BUSINESS_CONFIGURATION_CONFLICT`
- `PARTICIPANT_INPUT_INVALID`
- `PARTICIPANT_DUPLICATE_IN_INPUT`
- `PARTICIPANT_ALREADY_EXISTS`
- `PARTICIPANT_BATCH_VALIDATION_FAILED`
- `BUSINESS_INPUT_TOO_LARGE`
- `FORBIDDEN`
- `RECORD_VERSION_CONFLICT`
- `RELATION_TARGET_FORBIDDEN`

Errors use the common `{ code, message, details }` structure. Raw pasted text, SQL, Prisma details and server secrets are not returned or written to Audit.
