# Legacy migration Legacy Migration Runbook

## Safety boundary

Run from the repository root. The only authorized source is the ignored file at `private/legacy-feishu/客户合同与标准参编管理.base`.

Legacy migration preview commands must not target `internal_multitable`. The dry-run writer independently rejects database names that do not end in `legacy_migration_preview` or `legacy_migration_dryrun`. Legacy migration commit formal commands use a separate explicit commit path and must never be substituted for Legacy migration preview commands.

## 1. Baseline

```bash
pwd
git status --short --branch
git rev-parse HEAD
docker compose -f docker-compose.dev.yml ps
git check-ignore -v private/legacy-feishu/客户合同与标准参编管理.base
git check-ignore -v reports/legacy_migration/example.json
```

Stop if the source is not ignored, the worktree contains unknown edits or PostgreSQL is unhealthy.

## 2. Audit

```bash
pnpm migration:legacy:audit
```

Audit fingerprints the source before and after read, parses the bounded JSON/gzip snapshot, classifies Legacy tables and writes the ignored structure/mapping reports. It performs no database writes.

## 3. Preview

```bash
pnpm migration:legacy:preview
```

Preview writes zero database rows. Review:

- `reports/legacy_migration/migration-preview.md`
- `reports/legacy_migration/migration-mapping.md`
- `reports/legacy_migration/migration-conflicts.md`
- `reports/legacy_migration/migration-normalization-report.md`
- `reports/legacy_migration/migration-resolution-template.json`
- `reports/legacy_migration/participant-order-human-review.md`
- `reports/legacy_migration/participant-order-human-review.json`
- `reports/legacy_migration/participant-order-final-review.md`
- `reports/legacy_migration/relation-readiness-explanation.md`
- `reports/legacy_migration/formal-test-classification-review.md`
- `reports/legacy_migration/contact-fields-review.md`
- `reports/legacy_migration/human-decision-summary.md`

`PREVIEW_READY_WITH_MANUAL_REVIEW` is expected before a complete private resolution exists. `PREVIEW_READY` is valid only after strict resolution validation reaches zero unresolved review items; do not change code or silently normalize data to manufacture it.

Legacy migration audit reports may propose a participant order only when one helper order has exact normalized one-to-one set correspondence. Proposed values are evidence, not mutations. Contract `FORMAL` classification requires complete positive provenance evidence and cannot be inferred solely from the absence of a test marker.

## 4. Disposable dry-run

```bash
pnpm migration:legacy:dry-run
pnpm migration:legacy:verify
```

The first command recreates only `internal_multitable_legacy_migration_dryrun`, deploys Generic migrations, seeds a disposable admin, explicitly applies the Business configuration business manifest and writes only `READY` rows. The database remains available for human inspection.

The verify command is read-only and confirms:

- exactly two Target business metadata Tables;
- no physical `客户管理表`, `合同管理表` or `标准库`;
- expected READY contract/participant counts;
- exact Relation edge counts and Rollup values;
- Formula/Relation/Rollup values absent from `records.data`;
- normal Record audit rows.

## 5. Test and regression

```bash
pnpm test:migration:legacy
pnpm lint
pnpm typecheck
pnpm test
pnpm build
pnpm test:e2e
pnpm db:validate
pnpm db:generate
pnpm db:verify
pnpm db:rebuild:verify
pnpm business:ccs:verify
```

The integration test uses an isolated synthetic fixture and cleans `internal_multitable_legacy_migration_preview`. Real source reports and the real dry-run DB are not committed.

## 6. Human review gate

Human reviewers inspect all review items and create `private/migration/legacy_migration-resolutions.json` from the ignored catalog. Every decision retains the original source fingerprint, `legacy-migration-v2`, Target fingerprint and review item ID. The validator requires explicit field/classification decisions, approved expected counts, normalization-derived Relation evidence and a complete per-record participant order with no gap, duplicate, omission or extra row. Never place real resolution content in Git.

Legacy migration preview stops after a successful clean disposable dry-run and formal migration confirmation report. Legacy migration commit was executed only after explicit user authorization and the frozen identity/backup gates described below.

## 7. Formal migration preflight

Before any formal Record write, verify all five frozen identity values, resolve the configured database host/port/name/user without printing its password or URL, verify the Business configuration business configuration and require both Target Tables to have zero active and zero soft-deleted Records. A matching prior success summary also stops the run.

The completed run used:

- mapping version `legacy-migration-v2`;
- Target Schema fingerprint `bc0246f93c28d723185ab688e7cad73aa4cf66a1af6985484d858ca35a7839ae`;
- Migration Run ID `43ca09851a85b79fcba1cb2a8141f8b505c68b849fc05117008a7923072f9a5f`;
- frozen counts of 30 contracts, 28 participation Records and 11 Relation edges.

The explicit preflight applied the already approved Legacy migration mapping v2 Target metadata revision where required, then `business:ccs:verify` and the Target Schema fingerprint gate passed. No physical business SQL model or mirror Table was introduced.

## 8. One-time safety backup

Create a PostgreSQL custom-format dump under ignored `private/backups/legacy_migration/` before the transaction. Require mode `0600`, nonzero size, SHA-256 evidence and successful `pg_restore --list`. Restore it into a disposable database and verify the 14 core Tables and business metadata, then remove only that disposable database. Do not automatically restore over the formal database.

The completed pre-migration snapshot is `private/backups/legacy_migration/pre-legacy_migrationb-20260811-204000.dump`; it is retained locally, Git ignored and passed both list and disposable restore validation.

## 9. Explicit formal commit

The formal CLI requires all of the following; omitting any item keeps the command non-writing or makes it fail closed:

```text
MIGRATION_MODE=commit
MIGRATION_COMMIT_CONFIRMATION=<exact frozen migration Run ID>
MIGRATION_FORMAL_DATABASE_NAME=<explicit formal database name>
MIGRATION_BACKUP_PATH=<verified ignored dump path>
MIGRATION_BACKUP_SIZE=<verified byte size>
MIGRATION_BACKUP_SHA256=<verified digest>
MIGRATION_BACKUP_LIST_STATUS=PASS
MIGRATION_BACKUP_TEST_RESTORE_STATUS=PASS
```

The writer rechecks the frozen preview, database identity, configuration, prior summary and target emptiness under an advisory transaction lock. It creates all Records, Relations, per-source traces and the single summary in one Prisma transaction. Any database failure rolls back all migration writes; it never truncates the Target or automatically restores the backup.

## 10. Formal verification and duplicate protection

Run the read-only formal verifier with the same frozen backup evidence. It compares every source trace, canonical contract/participant projection, Relation, participant order, Formula/Rollup storage rule, View count and summary audit. Reports are written only to ignored `reports/legacy_migration/`, and the auxiliary receipt only to ignored `private/migration/`, all with mode `0600`.

The completed verification result is 30 contracts, 28 participation Records, 11 Relation edges, 17 unsigned participants and 11 signed participants. The ID-independent result fingerprint is `b16d3e5dcec3793ccf1913dd142300556d69e92a76e42951d96c93703f7b73db`, matching the approved dry-run result. A second identical commit attempt must and did fail with `MIGRATION_ALREADY_COMMITTED`; counts and the exactly-one success summary remained unchanged.

## 11. Regression isolation

All unit, integration, performance, browser and database rebuild tests must use disposable databases after formal migration. `pnpm db:legacy_migration:verify` wraps the original core database verifier in a dedicated disposable database. After regression, rerun formal verification and require the business counts to remain exactly 30/28/11.

Legacy migration Formal Legacy Migration is complete. Production baseline production deployment and product-level backup/restore remain `NOT_STARTED`; LAN deployment final E2E/LAN deployment remains `NOT_STARTED`.

## Failure and recovery

An external 429/502/503 is not a project failure. Preserve the worktree and rerun the interrupted command after service recovery.

If the source fingerprint changes, discard the previous preview/resolution and restart audit. If dry-run schema or data already exists, rerun `pnpm migration:legacy:dry-run`; its wrapper recreates only the fixed disposable database. Never reset Git or delete the Legacy source.
