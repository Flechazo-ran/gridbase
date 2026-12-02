#!/usr/bin/env bash
set -euo pipefail

views_database="internal_multitable_views_rebuild"

set -a
source .env
set +a

views_database_url="postgresql://${POSTGRES_USER}:${POSTGRES_PASSWORD}@${POSTGRES_HOST}:${POSTGRES_PORT}/${views_database}?schema=public"

cleanup() {
  docker exec internal-multitable-postgres-dev \
    psql -v ON_ERROR_STOP=1 -U "${POSTGRES_USER}" -d postgres \
    -c "DROP DATABASE IF EXISTS ${views_database} WITH (FORCE);" >/dev/null
}

trap cleanup EXIT
cleanup

docker exec internal-multitable-postgres-dev \
  psql -v ON_ERROR_STOP=1 -U "${POSTGRES_USER}" -d postgres \
  -c "CREATE DATABASE ${views_database};" >/dev/null

export DATABASE_URL="${views_database_url}"

pnpm db:deploy
pnpm --filter @internal-multitable/api db:verify
pnpm db:deploy
