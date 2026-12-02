#!/usr/bin/env bash
set -euo pipefail

legacy_migration_database="internal_multitable_legacy_migration_dryrun"
set -a
source .env
set +a
export DATABASE_URL="postgresql://${POSTGRES_USER}:${POSTGRES_PASSWORD}@${POSTGRES_HOST}:${POSTGRES_PORT}/${legacy_migration_database}?schema=public"
export NODE_ENV=test
pnpm --filter @internal-multitable/api migration:legacy:verify
