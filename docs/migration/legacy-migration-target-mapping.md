# Legacy migration Target Mapping Contract

## Frozen Target

Legacy migration maps into the Business configuration Target Schema without redesign. Target IDs are deployment-generated and resolved through business configuration verification.

Target metadata tables:

1. `客户合同信息表`
2. `标准参编情况表`

`客户管理` and `合同管理` remain Views. `标准库` does not exist as a Target physical table.

## Contract mapping

| Target field | Legacy source | Rule |
| --- | --- | --- |
| 客户单位 | 客户合同信息表.单位名称 -> 单位基础库.单位全称 | Exactly one valid relation; NFKC/trim/whitespace normalization |
| 标准名称 | 客户合同信息表.标准 -> 标准库.标准名称 | Exactly one valid relation; NFKC/trim/whitespace normalization |
| 签约日期 | 客户合同信息表.签订时间 | Convert millisecond timestamp to date-only in Legacy base timezone |
| 合同联系人 | 客户合同信息表.合同联系人 | Contract-level text; NFKC/trim normalization; no customer aggregation |
| 电话 | 客户合同信息表.电话 | Contract-level text; no numeric/phone parser |
| 邮箱 | 客户合同信息表.邮箱 | Contract-level text; blank remains blank; no inference or lower-casing |
| 合同金额 | 客户合同信息表.合同金额 | Finite number or blank; no sign constraint added |
| 累计到账金额 | 客户合同信息表.已支付金额 | Finite number or blank |
| 备注 | 客户合同信息表.备注 | Rich-text fragments become plain `long_text` |

`剩余应收` and `付款状态` are never imported; Business configuration Formula fields compute them from actual Target Field IDs. Deprecated fields `是否签订合同`, `合同编号`, `数据类型` and `数据状态` are never created or imported.

Legacy migration mapping v2 maps contract contact, phone and email after the approved `KEEP_AS_CONTRACT_FIELDS` decision. The audited nonblank counts are 30/30/29, and values remain attached to their individual contract rows. Owner, sync state, Legacy Formula and helper values are not mapped. Legacy attachment metadata is inventoried; Legacy migration preview does not read or migrate attachment bytes.

The ignored mapping report contains one disposition row for every Legacy Field, including its nonblank count and up to three redacted/truncated samples. A nonblank `UNMAPPED_FIELD` creates a fingerprint-bound manual-review item; an unknown Table with business Records does the same.

Each Legacy contract Source-of-Truth row remains one Target contract row. Same-unit/same-standard contracts remain multiple rows. Duplicate-like rows are reported and never automatically merged.

## Participant mapping

| Target field | Legacy source | Rule |
| --- | --- | --- |
| 标准名称 | 标准参编情况表.标准名称 Option label | Exact Option ID lookup, then deterministic normalization |
| 参编单位 | 标准参编情况表.参编单位名称 | NFKC/trim/whitespace normalization; remove wrapped source line breaks without fuzzy rewrite |
| 参编顺序 | 标准参编情况表.原始顺序 | Positive integer and complete `1..N` sequence per standard |
| 关联合同 | Recomputed | Exact normalized `参编单位 + 标准名称` match against imported active contracts |
| 备注 | 标准参编情况表.备注 | Rich-text fragments become plain `long_text` |

`合同数量` and `合同金额合计` are Rollups and are never imported. `导入批次号`, `参编方式`, `签约排序值` and Legacy computed amount fields remain report evidence only.

No-contract participation is valid and produces an empty Relation. One exact match produces one edge. Two or more exact matches produce all edges. Relation position is signing date ascending, blank last, then Target Record ID.

## Review rules

The following prevent a row or affected participant standard group from being written:

- missing/ambiguous required Relation references;
- invalid date or non-finite amount;
- unknown formal/test classification;
- attachment bytes requiring a later authorized workflow;
- duplicate-like contracts;
- duplicate standard/unit participants;
- missing, duplicate or non-contiguous participant order.
- a nonblank `UNMAPPED_FIELD` or an unknown Table containing Records.

Warnings such as a participant having zero contracts do not block migration.

Contract classification uses positive provenance evidence. A Source-of-Truth row must have unique resolvable unit and standard references, a valid signed date and contract amount, a valid-or-blank paid amount, and exactly one source reference from each Legacy mirror to be classified `FORMAL`. Merely lacking a test marker is insufficient; incomplete evidence produces `UNKNOWN` and requires review.

## Storage invariants

- Formula values are absent from `records.data`.
- Relation edges use `record_relations` as their fact source.
- Rollup values are absent from `records.data`.
- No source mirror data is copied.
- No business-specific SQL table or computed cache table exists.
- Legacy source Record IDs remain in private reports/run evidence, not Target business fields.

## Legacy migration commit contract

Legacy migration commit must use `legacy-migration-v2`, the current source fingerprint, Target Schema fingerprint and reviewed private resolution fingerprint bound to the same `migrationRunId`. It must not redesign Target Tables, add fuzzy matching, suppress deterministic exact matches, merge contracts or create an independent standard library.
