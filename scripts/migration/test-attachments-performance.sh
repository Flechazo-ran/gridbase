#!/usr/bin/env bash
set -euo pipefail

attachments_perf_database="internal_multitable_attachments_perf"
attachments_perf_storage="$(mktemp -d /private/tmp/internal_multitable_attachments_perf_storage.XXXXXX)"
set -a
source .env
set +a
attachments_perf_database_url="postgresql://${POSTGRES_USER}:${POSTGRES_PASSWORD}@${POSTGRES_HOST}:${POSTGRES_PORT}/${attachments_perf_database}?schema=public"

cleanup() {
  docker exec internal-multitable-postgres-dev psql -U "${POSTGRES_USER}" -d postgres -c "DROP DATABASE IF EXISTS ${attachments_perf_database} WITH (FORCE);" >/dev/null || true
  rm -rf "${attachments_perf_storage}"
}

trap cleanup EXIT
cleanup
mkdir -p "${attachments_perf_storage}"
docker exec internal-multitable-postgres-dev psql -U "${POSTGRES_USER}" -d postgres -c "CREATE DATABASE ${attachments_perf_database};" >/dev/null
export DATABASE_URL="${attachments_perf_database_url}"
export FILE_STORAGE_ROOT="${attachments_perf_storage}"
export NODE_ENV=test
export SESSION_SECRET="$(openssl rand -hex 32)"
export SESSION_COOKIE_NAME="imt_attachments_perf"
export SESSION_TTL_HOURS=12
export PASSWORD_MIN_LENGTH=10
export LOGIN_RATE_LIMIT_MAX=100
export LOGIN_RATE_LIMIT_WINDOW_MS=1000
pnpm --filter @internal-multitable/api db:deploy
pnpm --filter @internal-multitable/api db:seed
pnpm --filter @internal-multitable/api test:attachments:performance
