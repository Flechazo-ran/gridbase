#!/usr/bin/env bash
set -euo pipefail

attachments_database="internal_multitable_attachments_test"
attachments_storage="$(mktemp -d /tmp/internal_multitable_attachments_storage.XXXXXX)"
set -a
source .env
set +a
attachments_database_url="postgresql://${POSTGRES_USER}:${POSTGRES_PASSWORD}@${POSTGRES_HOST}:${POSTGRES_PORT}/${attachments_database}?schema=public"
cleanup() {
  docker exec internal-multitable-postgres-dev psql -U "${POSTGRES_USER}" -d postgres -c "DROP DATABASE IF EXISTS ${attachments_database} WITH (FORCE);" >/dev/null || true
  rm -rf "${attachments_storage}"
}
trap cleanup EXIT
cleanup
mkdir -p "${attachments_storage}"
docker exec internal-multitable-postgres-dev psql -U "${POSTGRES_USER}" -d postgres -c "CREATE DATABASE ${attachments_database};" >/dev/null
export DATABASE_URL="${attachments_database_url}"
export FILE_STORAGE_ROOT="${attachments_storage}"
export NODE_ENV=test
export SESSION_SECRET="$(openssl rand -hex 32)"
export SESSION_COOKIE_NAME="imt_attachments_test"
export SESSION_TTL_HOURS=12
export PASSWORD_MIN_LENGTH=10
export LOGIN_RATE_LIMIT_MAX=100
export LOGIN_RATE_LIMIT_WINDOW_MS=1000
pnpm --filter @internal-multitable/api db:deploy
pnpm --filter @internal-multitable/api db:seed
pnpm --filter @internal-multitable/api test:attachments
