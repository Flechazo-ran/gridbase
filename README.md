# GridBase

GridBase is an open-source, self-hosted multi-user table system (多维表格) built with Next.js, NestJS, and PostgreSQL. It provides tables and typed fields, records, relations, lookup/rollup, formulas, saved views, import/export, attachments, member permissions, trash, and audit logs.

The repository ships with an example business configuration (`business-configs/customer-contract-standard/`) for managing customer contracts, customers, standards, organizations, and participant lists. Contract facts live in `客户合同信息总表`; customer and standard management are derived views.

## Local Development

Requirements: Node.js 22+, pnpm 10+, and Docker Compose.

```bash
cp .env.example .env
pnpm install
./start-local.sh
```

The local Web and API entry points use ports 3100 and 3101. Stop or inspect them with `./stop-local.sh` and `./status-local.sh`.

Useful checks:

```bash
pnpm lint
pnpm typecheck
pnpm build
pnpm db:validate
pnpm deploy:verify
```

## Repository Layout

- `apps/`: Next.js Web and NestJS API applications.
- `packages/`: shared packages and formula engine.
- `apps/api/prisma/`: schema, migrations, seed, and database verification.
- `business-configs/templates/`: maintained import templates.
- `scripts/`: local, deployment, backup, restore, verification, and data utilities.
- `docker/` and `docker-compose*.yml`: container deployment assets.
- `docs/deployment/`: production operation and rapid-iteration guidance.

## Production Operations

Production configuration is local-only: create `.env.production` from `.env.production.example` and never commit it. PostgreSQL and attachment storage use Compose named volumes under the configured project identity. Backups belong outside Git.

All self-built production images use the same 12-character Git revision. For direct Compose operations, export it explicitly:

```bash
export IMAGE_TAG="$(git rev-parse --short=12 HEAD)"
docker compose --env-file .env.production -f docker-compose.prod.yml config
```

The production deployment helper derives this value automatically. Compose fails closed when `IMAGE_TAG` is absent; it never falls back to a mutable or stage-based tag.

Read [deployment documentation](docs/deployment/README.md) for first installation and recovery. For post-delivery code changes, follow [rapid iteration](docs/deployment/RAPID_ITERATION.md). The future server update entry point is `scripts/deployment/update-production.sh`; it performs a verified backup, fast-forward update, migration, idempotent bootstrap, application restart, and health check without deleting volumes.

The `initial-data` Compose profile retains the data initializer for an explicitly approved first installation only. It is not part of ordinary updates.

## Sample Data

The initial data seed (`apps/api/src/business/initial-data-seed.ts`) and test fixtures use fictional standard and organization names. Replace them with your own data for real deployments.

## License

[MIT](LICENSE)
