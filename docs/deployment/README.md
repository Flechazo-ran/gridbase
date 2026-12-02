# Internal Multitable Production Operations

This directory contains the current production workflow. Historical delivery reports and stage handoff logs are intentionally not active documentation.

## Production Baseline

- `docker-compose.prod.yml` defines PostgreSQL, one-shot deployment jobs, API, Web, and Nginx. One-shot jobs are run explicitly by `deploy-server.sh`, never by daily start.
- `IMAGE_TAG` and `WEB_IMAGE_TAG` identify the currently running API and Web images. Repository Git
  HEAD may advance for operational or documentation changes without changing either tag.
- `.env.production` is local-only and must be created from `.env.production.example`.
- PostgreSQL and attachments use persistent named volumes. Routine updates never delete them.
- `deploy-server.sh` is the release-artifact deployment path. `scripts/deployment/update-production.sh` remains the protected fast-forward Git update path and creates a verified backup before migrations.
- `scripts/backup.sh` writes production backups under `private/backups/production/` by default.

## Reading Order

1. [Production runbook](production-runbook.md)
2. [Deployment environment](environment.md)
3. [Business bootstrap](business-bootstrap.md)
4. [Backup and restore](backup-restore-runbook.md)
5. [Rapid Git iteration](RAPID_ITERATION.md)

## Lifecycle Entry Points

```bash
./deploy-server.sh                 # incremental deployment
./deploy-server.sh --force         # force full application rebuild/deploy
./start-server.sh                  # daily start; no build or data jobs
./stop-server.sh                   # daily stop; no volume deletion
./restore-server.sh <bundle> --confirm <backupId>
```

The Compose file fails when `IMAGE_TAG` is absent. It never uses a mutable fallback tag.

Successful application deployments are recorded atomically in the ignored
`private/deployment-state.json`. The default deploy compares that baseline with the current Git
HEAD and builds/recreates only affected services. A missing state file is bootstrapped only when
Git HEAD, `.env.production` image tags, and both running API/Web image tags agree; otherwise use
`--force` after reviewing the running images.

## Safety Boundaries

- Never run `docker compose down -v`, `docker volume rm`, or `prisma migrate reset` against business data.
- Never commit `.env.production`, `.env.server`, dumps, attachment archives, `private/`, reports, logs, or release archives.
- The `initial-data` profile is an explicit first-installation data initializer. It is not part of routine startup or Git updates.
- Restore requires an exact backup-ID confirmation and an empty, reviewed target; `--replace` is explicit and destructive.
- Git source history and PostgreSQL/attachment backups are separate recovery assets.
