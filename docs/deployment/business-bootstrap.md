# Business Bootstrap and Backup Boundaries

## First deployment

Production uses one ordered Compose chain:

```text
postgres (healthy)
  -> migrate (prisma migrate deploy)
  -> seed (idempotent initial administrator)
  -> business-bootstrap (metadata, fields, relations, options and views)
  -> api
  -> web / nginx
```

Start it with the reviewed production environment:

```bash
export IMAGE_TAG="$(git rev-parse --short=12 HEAD)"
./deploy-server.sh
docker compose --env-file .env.production -f docker-compose.prod.yml ps
```

`business-bootstrap` is transactional and takes a PostgreSQL advisory lock. It creates or reuses the six current compatibility surfaces: `客户合同信息总表`, `客户管理表`, internal `合同管理表` (displayed as `标准管理表`), `标准库`, `单位信息库`, and `参编名单导入表`. Customer and standard management are read-only derived surfaces; their `records` remain empty. Contract fields point to the unit and standard master records through metadata Relations. The administrator has implicit `manage` access to every active table.

Historical data-convergence commands are not part of the production startup path. New deployments use the production Compose startup chain, which invokes the compiled bootstrap CLI automatically.

The service exits non-zero with an explicit message if the administrator seed was skipped, a duplicate active table exists, a required Relation is invalid, or a derived table contains physical records. Re-running it is supported:

```bash
docker compose --env-file .env.production -f docker-compose.prod.yml run --rm business-bootstrap node dist/bootstrap/business-bootstrap.cli.js verify
```

## What is backed up

Keep three artifacts separate:

1. **System structure**: Git revision, Prisma migrations, compiled bootstrap code, and Compose files. Rebuild these from Git; do not restore them from a database dump.
2. **Business data**: PostgreSQL backup created by `scripts/backup.sh`. It includes users, permissions, metadata, records, Relations, participant list versions/members, views, and audit history. Verify before restore with `scripts/backup/verify-backup.sh` and restore only into a reviewed target with `scripts/restore/restore-backup.sh`.
3. **File data**: the `attachments_data` Docker volume (`FILE_STORAGE_ROOT`). Back up the volume directory independently and restore it together with the PostgreSQL backup so attachment metadata and private files remain paired.

A database restore does not recreate missing attachment files, and a file-volume restore does not recreate database metadata. Never use `docker compose down -v` during a formal backup or restore.

## Verification commands

For a running API image, the same checks are available without changing data:

```bash
docker compose --env-file .env.production -f docker-compose.prod.yml run --rm business-bootstrap node dist/bootstrap/business-bootstrap.cli.js verify
pnpm --filter @internal-multitable/api business:bootstrap:verify
# or from the repository root against production Compose
bash scripts/deployment/verify-business-bootstrap.sh .env.production
```
