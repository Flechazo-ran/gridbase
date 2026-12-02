# Backup and Restore Runbook

Production baseline backups are private bundles under `private/backups/production/` and are ignored by Git. A bundle contains:

- `database.dump`: custom-format `pg_dump --no-owner --no-acl`;
- `attachments.tar.gz`: attachment files only, excluding temporary and purge staging directories;
- `manifest.json`: `backupFormatVersion`, backup ID, Git commit, database metadata, migration/count summary, attachment file count, and component hashes;
- `checksums.sha256`: SHA256 hashes for all three files.

## Create and Verify

```bash
BACKUP_DATABASE_CONTAINER=internal-multitable-postgres-dev \
BACKUP_DATABASE_NAME=internal_multitable \
BACKUP_DATABASE_USER=internal_multitable \
BACKUP_ATTACHMENT_ROOT=$PWD/storage/attachments \
pnpm backup:create

pnpm backup:verify private/backups/production/backup-<backup-id>
```

For a running Compose deployment, use `BACKUP_MODE=compose BACKUP_ENV_FILE=.env.production`. The wrapper resolves the attachment volume from the running API container and creates a consistent database and attachment bundle without deleting volumes.

Creation is read-only with respect to the database. The tool rejects unsafe attachment symlinks, records a file count, checks the custom dump with `pg_restore --list`, validates archive paths and link types, writes files mode `0600` and the bundle directory mode `0700`, then verifies the completed bundle. It never applies retention deletion or a scheduled purge.

The manifest `appGitCommit` and the backup ID revision suffix use the same strict source-version resolver as deployment scripts: Git HEAD in a working tree, or validated `source-info.json` in a release package without `.git`. Release metadata must contain a 40-character lowercase commit and the matching 12-character image tag; the tool does not guess when metadata is absent or inconsistent.

## Restore to the Production Target

Use `./restore-server.sh <bundle> --confirm <backupId>` on the production release. The wrapper resolves the database and attachment volume from `.env.production` and `docker-compose.prod.yml`; the source database in `manifest.json` is audit metadata only. API/Web/Nginx are stopped while PostgreSQL remains running, and restore success starts only long-running services.

```bash
./restore-server.sh private/backups/production/backup-<backup-id> --confirm <backup-id>
```

The default path rejects a non-empty target. A replacement requires the explicit destructive form:

```bash
./restore-server.sh private/backups/production/backup-<backup-id> --replace --confirm <backup-id>
```

Production attachments are restored to the Compose `attachments_data` volume and are owned by the API runtime UID/GID `1001:1001`. Staging is unique per run and cleaned after success or failure.

After restore, run the current API integration and health checks against the disposable target before any cutover. Do not use a record-count verifier tied to historical delivery fixtures.

On failure, the formal database is untouched. Remove only disposable restore targets after recording verification results. Missing or wrong confirmation, corrupted dump/archive/manifest/checksum, missing files, traversal, absolute paths, links, and non-empty DB/directory/volume targets fail closed. `pnpm test:backup-restore <bundle>` performs these checks against copied bundles and unique disposable targets.

Production baseline never installs cron or deletes older backups. The Legacy migration pre-migration backup and the validated Production baseline post-migration backup must both be retained until an explicit future retention decision.
