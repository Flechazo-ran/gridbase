# Legacy migration Legacy Feishu Migration Architecture

## Scope

Legacy migration preview provides a read-only audit, deterministic preview and disposable-database dry-run for the single authorized Legacy Feishu `.base` source. Legacy migration commit consumes only the frozen, fully resolved Legacy migration mapping v2 plan and writes it to the explicitly identified formal local target in one transaction. Neither operation modifies the Legacy source or contacts Feishu over the network.

The Business configuration Target Schema remains frozen. Migration creates metadata Records only in `客户合同信息表` and `标准参编情况表`; it does not add Prisma models or physical business SQL tables.

## Isolation and dependency direction

The implementation lives under `apps/api/src/modules/migration/legacy-feishu/` and depends on the generic metadata/Record services plus the isolated Business configuration business configuration service.

```text
LegacyReader -> LegacySnapshot -> Normalizer -> Mapper -> Resolution Validator -> Preview -> DryRunWriter
                                                               |
                                                               +-> ignored reports/legacy_migration

DryRunWriter -> Business configuration ConfigService -> RecordsService -> generic metadata tables

FormalWriter -> frozen identity + backup evidence + empty-target gate
             -> one Prisma transaction -> RecordsService -> record_relations + Audit
             -> read-only formal verification + ignored report/receipt
```

Generic Table, Field, Record, Relation, Formula, View, Attachment, Import/Export and Trash modules do not import migration code and contain no Legacy branches.

## Reader boundary

Before parsing, the Reader records the source real path, byte length, modification time and SHA-256. It fingerprints the file again after parsing and fails with `LEGACY_SOURCE_CHANGED_DURING_READ` if the source changes.

The authorized file is a JSON envelope containing base64 gzip sections. The Reader:

- limits source size to 100 MiB and each decompressed section to 64 MiB;
- parses JSON only and never executes macros, code, workflow nodes or URLs;
- never follows external links or performs network access;
- summarizes automations and forms without copying webhook tokens or share configuration;
- classifies every Legacy Field as `MAPPED`, `IGNORE`, `REFERENCE_ONLY`, `DERIVED`, `DEPRECATED` or `UNMAPPED_FIELD`, with nonblank counts and redacted/truncated samples in ignored reports;
- does not read attachment bytes;
- does not modify, move, rename or delete the source.

## Source classification

| Legacy table | Classification | Handling |
| --- | --- | --- |
| 客户合同信息表 | `SOURCE_OF_TRUTH` | One source row per Target signed contract |
| 标准参编情况表 | `SOURCE_OF_TRUTH` | One source row per Target standard participant after validation |
| 客户管理表 | `MIRROR` | Reference consistency audit only |
| 合同管理表 | `MIRROR` | Reference consistency audit only |
| 标准库 | `REFERENCE` | Resolves standard Relation display values; no Target table |
| 单位基础库 | `REFERENCE` | Resolves unit Relation display values; no Target table |
| 参编名单导入表 | `IMPORT_HELPER` | Batch/order evidence only; no Target records |

Unknown tables remain `UNKNOWN` and require manual mapping. Nothing unknown is automatically imported.

## Deterministic identity rules

Entity names use NFKC, trim, horizontal whitespace collapse and deterministic removal of wrapped source line breaks; ordinary same-line spaces remain unchanged. Latin letters are case-insensitive only for matching keys. Raw and normalized identity values are both retained in the ignored report.

There is no contains, prefix, pinyin, fuzzy, AI or legal-entity-name rewrite. Similar names remain different.

Rows are classified deterministically as `FORMAL`, `TEST` or `UNKNOWN`. Explicit unit/standard test or demo markers produce `TEST`. `FORMAL` requires positive Legacy provenance evidence: a Source-of-Truth contract row, unique resolvable unit and standard references, valid signed date and contract amount, valid-or-blank paid amount, and exactly one source reference from each Legacy mirror. Missing identity or incomplete positive evidence produces `UNKNOWN`. Absence of a test marker is never sufficient to infer `FORMAL`; `TEST` rows are excluded by default and `UNKNOWN` rows require review.

## Preview and conflict model

Preview writes zero database rows. Every mapped row has `READY`, `REVIEW` or `EXCLUDED` status.

- Duplicate-like contracts are retained as separate rows and marked for review; no merge occurs.
- Duplicate standard/unit participants are marked for review; no deduplication occurs.
- Participant order must be one complete `1..N` sequence per standard. Missing or repeated cross-batch values mark the whole standard group for review. The migration does not invent a combined order.
- A participant with no exact contract is legal and does not require review solely for that reason.
- Multiple exact unit/standard contracts are all matched.
- Legacy relation IDs are never copied to Target; Target relations are recomputed from normalized exact unit and standard values.
- Nonempty unknown Tables and nonblank `UNMAPPED_FIELD` values require human review; neither is silently discarded.

## Run binding and manual resolution

`migrationRunId` is SHA-256 over the source SHA-256, mapping version, ID-independent Target Schema fingerprint and canonical private resolution fingerprint. Every ignored resolution binds:

- `sourceFingerprint`;
- `mappingVersion`;
- `targetSchemaFingerprint`;
- deterministic `reviewItemId` values.

A resolution from a different source, mapping version or Target fingerprint is rejected. Validation also rejects unknown actions/items, duplicate decisions, omitted participants, extra participants, duplicate/gapped order, changed helper partial order and incomplete classification counts. Resolution is all-or-nothing.

Legacy migration mapping v2 uses mapping version `legacy-migration-v2`. It binds the positive classification-evidence rule, the three approved contract-level contact mappings, the complete participant order resolution and the revised Relation expectation after deterministic line-wrap normalization. Older resolutions are invalid.

The relation revision does not change matcher semantics. A sanitized identity such as `示范工业 \n大学` normalizes to `示范工业大学`; when normalized unit and standard both equal a normalized contract identity, the Relation is required. The migration never suppresses an exact match to preserve an earlier provisional statistic.

## Human review package

The ignored report suite includes participant-order evidence, Relation readiness reconciliation, per-contract classification evidence, contact-field distribution analysis and a human-readable decision summary. Legacy migration mapping v2 applies only the explicit ignored resolution to the preview/dry-run; it never modifies Legacy data or the formal Target database.

## Dry-run writer

The writer refuses any database whose name does not end in `legacy_migration_preview` or `legacy_migration_dryrun`. The real Legacy migration preview command recreates only `internal_multitable_legacy_migration_dryrun`.

It explicitly applies the Business configuration manifest, requires both Target business tables to contain zero active Records, and writes all `READY` rows in one transaction through `RecordsService`. Contracts are written first. Participant relations are then built from created Target Record IDs and sorted by signing date ascending, blank dates last, then Target Record ID.

`REVIEW` and `EXCLUDED` rows receive zero Target writes. Formula, Relation and Rollup values are verified as computed/normalized storage rather than JSONB cache fields. Normal Record and Relation audit paths remain active.

Contracts and participants use one bulk write each. Exact relation matching uses an in-memory key index, and verification materializes computed Records through bounded 200-row list pages rather than one `get` query per Record.

## Reports and privacy

All real-data reports are written with private file permissions under Git-ignored `reports/legacy_migration/`. The report set contains fingerprint, structure, mapping, normalization, conflicts, preview, resolution template and dry-run verification in JSON/Markdown form.

Tracked source, docs and tests contain no real row values, credentials, webhook tokens, share tokens, attachment bytes or report copies.

## Formal commit boundary

The Legacy migration commit writer is not a default mode. It requires `MIGRATION_MODE=commit`, the exact frozen migration Run ID as confirmation, the explicitly confirmed formal database name and verified backup evidence. It rejects disposable database suffixes, an incompatible business configuration, a non-empty Target including soft-deleted Records, a prior success summary, changed counts or any identity mismatch.

The frozen write set is 30 contracts, 28 participation Records and 11 exact-normalized Relation edges. Contract and participant Records are created through the generic `RecordsService` with one shared Prisma transaction. The same transaction writes per-source migration traces and one summary event. Formula and Rollup values remain computed; Relation state remains authoritative in `record_relations`.

The existing append-only audit schema is preserved without a Legacy migration database migration. The safe equivalent summary representation is `action=IMPORT`, `eventType=LEGACY_MIGRATION_COMMITTED`, `resourceType=migration`. Its metadata contains only the frozen identity, aggregate counts, timestamp and actor context. Per-record traces use `eventType=LEGACY_RECORD_MIGRATED`; raw contact, phone, email, notes, storage paths and secrets are excluded.

## Formal verification result

The completed formal run is bound to mapping `legacy-migration-v2`, Target Schema fingerprint `bc0246f93c28d723185ab688e7cad73aa4cf66a1af6985484d858ca35a7839ae` and Migration Run ID `43ca09851a85b79fcba1cb2a8141f8b505c68b849fc05117008a7923072f9a5f`.

Verification confirmed 30/30 contract traces, 28/28 participation traces, 11 Relation edges, complete participant order, 17 participants without contracts, 11 with one contract and none with multiple contracts. All public business Views returned the expected counts; Formula and Rollup values computed without persistence in `records.data`. The canonical ID-independent result fingerprint is `b16d3e5dcec3793ccf1913dd142300556d69e92a76e42951d96c93703f7b73db` and matches the approved dry-run dataset.

The pre-migration PostgreSQL custom-format backup passed `pg_restore --list` and a disposable restore verification. The identical formal commit command was rejected after success, leaving exactly one migration summary and unchanged 30/28/11 counts. Real reports, resolution, receipt and backup remain Git ignored with private permissions.

## Scope boundary

Legacy migration Formal Legacy Migration is `COMPLETED`. Production deployment and the product-level backup/restore feature remain Production baseline `NOT_STARTED`; final LAN deployment and final deployment E2E remain LAN deployment `NOT_STARTED`.
