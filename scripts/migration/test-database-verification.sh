#!/usr/bin/env bash
set -euo pipefail

legacy_migration_database="internal_multitable_legacy_migration_dbverify"

set -a
source .env
set +a

legacy_migration_database_url="postgresql://${POSTGRES_USER}:${POSTGRES_PASSWORD}@${POSTGRES_HOST}:${POSTGRES_PORT}/${legacy_migration_database}?schema=public"

cleanup() {
  docker exec internal-multitable-postgres-dev \
    psql -v ON_ERROR_STOP=1 -U "${POSTGRES_USER}" -d postgres \
    -c "DROP DATABASE IF EXISTS ${legacy_migration_database} WITH (FORCE);" >/dev/null
}

trap cleanup EXIT
cleanup

docker exec internal-multitable-postgres-dev \
  psql -v ON_ERROR_STOP=1 -U "${POSTGRES_USER}" -d postgres \
  -c "CREATE DATABASE ${legacy_migration_database};" >/dev/null

export DATABASE_URL="${legacy_migration_database_url}"

pnpm db:deploy
pnpm db:verify
