#!/usr/bin/env bash
set -euo pipefail

verify_database="gridbase_dbverify"

set -a
source .env
set +a

verify_database_url="postgresql://${POSTGRES_USER}:${POSTGRES_PASSWORD}@${POSTGRES_HOST}:${POSTGRES_PORT}/${verify_database}?schema=public"

cleanup() {
  docker exec gridbase-postgres-dev \
    psql -v ON_ERROR_STOP=1 -U "${POSTGRES_USER}" -d postgres \
    -c "DROP DATABASE IF EXISTS ${verify_database} WITH (FORCE);" >/dev/null
}

trap cleanup EXIT
cleanup

docker exec gridbase-postgres-dev \
  psql -v ON_ERROR_STOP=1 -U "${POSTGRES_USER}" -d postgres \
  -c "CREATE DATABASE ${verify_database};" >/dev/null

export DATABASE_URL="${verify_database_url}"

pnpm db:deploy
pnpm db:verify
