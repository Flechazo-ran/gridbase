# Business configuration Customer Contract and Standard Participation

## Final Business Model

Business configuration is the first production-shaped business configuration built on the generic platform. The target contains exactly two metadata-backed physical Data Tables:

1. `客户合同信息表`
2. `标准参编情况表`

`客户管理` and `合同管理` are public Views over `客户合同信息表`. They never copy or summarize Records into mirror Tables. `标准库` is merged into `标准参编情况表`; there is no independent target Table and users do not maintain a standard catalog first.

The configuration is declared in `business-configs/customer-contract-standard/manifest.ts`. Deployment-created Table, Field and View IDs are resolved dynamically. There are no fixed UUIDs and no business-specific PostgreSQL models.

## 客户合同信息表

One row represents one signed contract. The same customer and standard may have any number of independent contract rows; no composite uniqueness rule is defined.

| Field | Type | Required | Configuration |
|---|---|---:|---|
| 客户单位 | text, primary | yes | `uniqueValue=false` |
| 标准名称 | text | yes | `uniqueValue=false` |
| 签约日期 | date | no | `includeTime=false`, `YYYY-MM-DD` |
| 合同联系人 | text | no | contract-level, non-unique, editable |
| 电话 | text | no | contract-level, non-unique, editable |
| 邮箱 | text | no | contract-level, non-unique, editable |
| 合同金额 | currency | no | CNY, precision 2 |
| 累计到账金额 | currency | no | CNY, precision 2 |
| 剩余应收 | formula | readonly | currency, CNY, precision 2 |
| 付款状态 | formula | readonly | text |
| 备注 | long_text | no | none |

Forbidden legacy fields are absent: `是否签订合同`, `合同编号`, `数据类型`, and `数据状态`. A Record in this Table already means that a contract was signed.

The remaining receivable formula is generated with the actual Field IDs:

```text
COALESCE(FIELD("<合同金额 Field ID>"), 0)
- COALESCE(FIELD("<累计到账金额 Field ID>"), 0)
```

Payment status uses the safe Formulas DSL and the same stable Field-ID references. A positive fully paid contract returns `已全额付款`; a positive receipt below the contract amount returns `部分付款`; otherwise it returns `未付款`. Blank amount values are treated as zero and do not produce `NaN` or a runtime formula error.

Formula results are materialized on read and are never stored in `records.data`.

## Contract Views

The generic `全部记录` View remains in place.

| View | Group | Sort | First visible field |
|---|---|---|---|
| 客户管理 | 客户单位 ASC | 签约日期 DESC, 标准名称 ASC | 客户单位 |
| 合同管理 | none | 签约日期 DESC, 客户单位 ASC | 客户单位 |

Both Views use the same Field order: 客户单位, 标准名称, 签约日期, 合同联系人, 电话, 邮箱, 合同金额, 累计到账金额, 剩余应收, 付款状态, 备注. Editing a Record through either View changes the same underlying Record.

## 标准参编情况表

One row represents one participating unit within one standard. Repeating a standard across rows is required because a standard can have many participants. The original pasted order is stored explicitly.

| Field | Type | Required | Configuration |
|---|---|---:|---|
| 标准名称 | text, primary | yes | `uniqueValue=false` |
| 参编单位 | text | yes | none |
| 参编顺序 | number | yes | precision 0 |
| 关联合同 | relation | no | target 客户合同信息表, `multiple=true` |
| 合同数量 | rollup | readonly | count over 关联合同 |
| 合同金额合计 | rollup | readonly | sum 客户合同信息表.合同金额 |
| 备注 | long_text | no | none |

An empty `关联合同` is a valid unsigned participation state. It is not an invalid Record and no separate contract flag is stored. Relation edges are authoritative in `record_relations`; Relation and Rollup values are not persisted in `records.data`.

## Participation Views

The generic `全部记录` View remains in place.

| View | Filter | Group | Sort |
|---|---|---|---|
| 全部参编单位 | none | none | 标准名称 ASC, 参编顺序 ASC |
| 标准参编情况预览 | none | 标准名称 ASC | 参编顺序 ASC |
| 已签约单位 | 关联合同 is not empty | none | 标准名称 ASC, 参编顺序 ASC |
| 未签约单位 | 关联合同 is empty | none | 标准名称 ASC, 参编顺序 ASC |

All use the order 标准名称, 参编单位, 参编顺序, 关联合同, 合同数量, 合同金额合计, 备注.

## Participant Paste Parser

The isolated business parser accepts a standard name and pasted participant text. It applies NFKC, trims and collapses horizontal whitespace, splits primarily on `、`, and falls back to non-empty lines only when no `、` exists. Wrapped PDF/Word line breaks inside delimiter tokens become one space. Empty tokens are ignored and the remaining token order becomes `1..n`.

The parser does not fuzzy-match, use AI, rewrite legal entity names, or silently deduplicate. A normalized duplicate in one input returns `PARTICIPANT_DUPLICATE_IN_INPUT` and blocks Commit. Inputs are capped at 50,000 characters and 500 participants.

## Exact Contract Matcher

Matching uses both `参编单位 = 客户单位` and `标准名称 = 标准名称` after NFKC, trim/whitespace normalization and Latin case folding. It does not use contains, prefix, pinyin, fuzzy or AI matching.

Zero matches is valid and stores no Relation. One match stores one Relation. Two or more exact matches store all matches; this is the required same-unit/same-standard multi-contract behavior, not ambiguity. Relation order is signed date ascending, blank dates last, then Record ID. Only active contract Records participate.

The implementation loads active contracts once, builds an in-memory key map, and does not scan the complete contract list once per participant.

## Preview, Atomic Commit and Rematch

Preview parses, checks existing active participation rows and shows exact contract matches without writing. Commit checks the preview token, reparses, rechecks permissions, serializes commits for the normalized standard with a PostgreSQL transaction advisory lock, rechecks active duplicates, rematches contracts and delegates all Record/Relation/Audit writes to `RecordsService.batchWrite` in that same transaction. Any failure creates zero rows.

An active `(标准名称, 参编单位)` already present returns `PARTICIPANT_ALREADY_EXISTS`. This business invariant is enforced in the isolated transaction rather than adding a generic composite unique constraint.

Rematch explicitly rebuilds only `关联合同` from current active contracts. It does not modify standard, participant, order or notes. Selected-record requests carry Record versions; stale versions return `RECORD_VERSION_CONFLICT` (`409`). A successful updated Record increments version once. Creating a later contract never triggers a generic Record hook; the user runs Rematch explicitly.

## Permissions and Audit

Workflow use requires `edit` on 标准参编情况表 and `view` on 客户合同信息表. Administrators pass implicitly. A Viewer with only `view` can inspect Tables and Views but receives `403` for Preview/Commit/Rematch and Record mutation. Revoking contract view immediately makes matching return `403` through the central `PermissionService`.

Batch-created and rematched Records use the normal Record and semantic Relation audit path. Raw pasted text is not written to Audit. No secret or client-selected Table/Field ID is accepted by the business API.

## Generic Core Isolation

The dependency direction is business module to generic Tables, Fields, Views, Records and Permission services. Generic engines do not import the business module and contain no Chinese business-name branches. Application startup registers routes only; it never applies the manifest. An unrelated Table such as `设备台账` keeps normal generic Fields and Record behavior.

The Prisma schema remains the 14 generic core tables. Business configuration introduces no `Customer`, `Contract`, `Standard`, or `Participant` SQL model, mirror table, cache table, or migration.

## Acceptance and Legacy migration Contract

Disposable integration fixtures cover full/partial/unpaid formulas, two contracts for one unit and standard, unsigned participants, original order, duplicate rejection, concurrent Commit, later contract Rematch, soft-delete/restore matching, permissions, Audit and persistence boundaries. Performance smoke uses 10k contracts, 10k participants and 1k rematches; the business matcher performs two source Record reads and server-side View pages remain capped at 200.

This document and the manifest are the Legacy migration target contract: target Table names, Field names/types, Relation, Formula, Rollup, Views and normalization rules must not be redesigned during migration. Legacy migration mapping v2 adds only `合同联系人`, `电话` and `邮箱` as optional contract-level text fields after approved Legacy preservation review (nonblank statistics 30/30/29); it adds no physical Table or SQL model. Formal Legacy migration remains `NOT_STARTED` until Legacy migration commit authorization.
