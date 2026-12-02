#!/usr/bin/env bash
set -euo pipefail

legacy_migration_database="internal_multitable_legacy_migration_preview"
set -a
source .env
set +a
legacy_migration_database_url="postgresql://${POSTGRES_USER}:${POSTGRES_PASSWORD}@${POSTGRES_HOST}:${POSTGRES_PORT}/${legacy_migration_database}?schema=public"
cleanup() {
  docker exec internal-multitable-postgres-dev psql -U "${POSTGRES_USER}" -d postgres -c "DROP DATABASE IF EXISTS ${legacy_migration_database} WITH (FORCE);" >/dev/null || true
}
trap cleanup EXIT
cleanup
docker exec internal-multitable-postgres-dev psql -U "${POSTGRES_USER}" -d postgres -c "CREATE DATABASE ${legacy_migration_database};" >/dev/null
export DATABASE_URL="${legacy_migration_database_url}"
export NODE_ENV=test
export SESSION_SECRET="$(openssl rand -hex 32)"
export SESSION_COOKIE_NAME="imt_legacy_migration_preview"
export SESSION_TTL_HOURS=12
export PASSWORD_MIN_LENGTH=10
export LOGIN_RATE_LIMIT_MAX=100
export LOGIN_RATE_LIMIT_WINDOW_MS=1000
pnpm --filter @internal-multitable/business-configs-customer-contract-standard build
pnpm --filter @internal-multitable/api db:deploy
pnpm --filter @internal-multitable/api db:seed
pnpm --filter @internal-multitable/api test:migration:legacy
