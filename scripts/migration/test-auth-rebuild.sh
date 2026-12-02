#!/usr/bin/env bash
set -euo pipefail

auth_database="internal_multitable_auth_rebuild"

set -a
source .env
set +a

auth_database_url="postgresql://${POSTGRES_USER}:${POSTGRES_PASSWORD}@${POSTGRES_HOST}:${POSTGRES_PORT}/${auth_database}?schema=public"

cleanup() {
  docker exec internal-multitable-postgres-dev \
    psql -v ON_ERROR_STOP=1 -U "${POSTGRES_USER}" -d postgres \
    -c "DROP DATABASE IF EXISTS ${auth_database} WITH (FORCE);" >/dev/null
}

trap cleanup EXIT
cleanup

docker exec internal-multitable-postgres-dev \
  psql -v ON_ERROR_STOP=1 -U "${POSTGRES_USER}" -d postgres \
  -c "CREATE DATABASE ${auth_database};" >/dev/null

export DATABASE_URL="${auth_database_url}"

pnpm db:deploy
pnpm --filter @internal-multitable/api db:verify
pnpm db:deploy
