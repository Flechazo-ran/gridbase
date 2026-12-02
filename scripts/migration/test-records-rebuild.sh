#!/usr/bin/env bash
set -euo pipefail

records_database="gridbase_records_rebuild"

set -a
source .env
set +a

records_database_url="postgresql://${POSTGRES_USER}:${POSTGRES_PASSWORD}@${POSTGRES_HOST}:${POSTGRES_PORT}/${records_database}?schema=public"

cleanup() {
  docker exec gridbase-postgres-dev \
    psql -v ON_ERROR_STOP=1 -U "${POSTGRES_USER}" -d postgres \
    -c "DROP DATABASE IF EXISTS ${records_database} WITH (FORCE);" >/dev/null
}

trap cleanup EXIT
cleanup

docker exec gridbase-postgres-dev \
  psql -v ON_ERROR_STOP=1 -U "${POSTGRES_USER}" -d postgres \
  -c "CREATE DATABASE ${records_database};" >/dev/null

export DATABASE_URL="${records_database_url}"

pnpm db:deploy
pnpm --filter @gridbase/api db:verify
pnpm db:deploy
