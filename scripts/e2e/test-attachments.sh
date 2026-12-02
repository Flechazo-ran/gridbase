#!/usr/bin/env bash
set -euo pipefail

attachments_e2e_database="internal_multitable_attachments_e2e"
attachments_e2e_api_port="${API_PORT:-3041}"
attachments_e2e_web_port="${WEB_PORT:-3040}"
attachments_e2e_storage="$(mktemp -d /private/tmp/internal_multitable_attachments_e2e_storage.XXXXXX)"
set -a
source .env
set +a

export API_PORT="${attachments_e2e_api_port}"
export WEB_PORT="${attachments_e2e_web_port}"
export API_ORIGIN="http://localhost:${API_PORT}"
export WEB_ORIGIN="http://localhost:${WEB_PORT}"
export NEXT_DIST_DIR=".next-attachments-e2e"
export TEST_E2E_API_PORT="${API_PORT}"
export TEST_E2E_WEB_PORT="${WEB_PORT}"
export TEST_E2E_API_ORIGIN="${API_ORIGIN}"
export TEST_E2E_WEB_ORIGIN="${WEB_ORIGIN}"
export DATABASE_URL="postgresql://${POSTGRES_USER}:${POSTGRES_PASSWORD}@${POSTGRES_HOST}:${POSTGRES_PORT}/${attachments_e2e_database}?schema=public"
export FILE_STORAGE_ROOT="${attachments_e2e_storage}"
export SESSION_SECRET="$(openssl rand -hex 32)"
export SESSION_COOKIE_NAME="imt_attachments_e2e"
export LOGIN_RATE_LIMIT_MAX=100
export LOGIN_RATE_LIMIT_WINDOW_MS=1000
export TEST_E2E_DISPOSABLE_DATABASE=true

attachments_e2e_suffix="$(openssl rand -hex 6)"
attachments_e2e_admin_password="Admin-$(openssl rand -hex 16)"
export ATTACHMENTS_E2E_SUFFIX="${attachments_e2e_suffix}"
export ATTACHMENTS_E2E_ADMIN_USERNAME="attachments_admin_${attachments_e2e_suffix}"
export ATTACHMENTS_E2E_ADMIN_PASSWORD="${attachments_e2e_admin_password}"
export ATTACHMENTS_E2E_TEMP_PASSWORD="Temp-$(openssl rand -hex 16)"
export ATTACHMENTS_E2E_CHANGED_PASSWORD="Changed-$(openssl rand -hex 14)"

# The shared Playwright setup creates these historical auth fixtures.
export AUTH_E2E_NORMAL_USERNAME="attachments_legacy_normal_${attachments_e2e_suffix}"
export AUTH_E2E_NORMAL_PASSWORD="Normal-$(openssl rand -hex 16)"
export AUTH_E2E_FORCED_USERNAME="attachments_legacy_forced_${attachments_e2e_suffix}"
export AUTH_E2E_FORCED_PASSWORD="Current-$(openssl rand -hex 16)"
export ADMIN_E2E_ADMIN_USERNAME="${ATTACHMENTS_E2E_ADMIN_USERNAME}"
export ADMIN_E2E_ADMIN_PASSWORD="${attachments_e2e_admin_password}"
export ADMIN_E2E_CREATED_USERNAME="attachments_legacy_created_${attachments_e2e_suffix}"
export ADMIN_E2E_TABLE_A_NAME="attachments_legacy_a_${attachments_e2e_suffix}"
export ADMIN_E2E_TABLE_B_NAME="attachments_legacy_b_${attachments_e2e_suffix}"
export TABLES_FIELDS_E2E_ADMIN_USERNAME="attachments_legacy_tables_fields_admin_${attachments_e2e_suffix}"
export TABLES_FIELDS_E2E_ADMIN_PASSWORD="Admin-$(openssl rand -hex 16)"
export TABLES_FIELDS_E2E_USERNAME="attachments_legacy_tables_fields_user_${attachments_e2e_suffix}"
export TABLES_FIELDS_E2E_TABLE_NAME="attachments_legacy_tables_fields_${attachments_e2e_suffix}"

drop_database() {
  docker exec internal-multitable-postgres-dev psql -v ON_ERROR_STOP=1 -U "${POSTGRES_USER}" -d postgres -c "DROP DATABASE IF EXISTS ${attachments_e2e_database} WITH (FORCE);" >/dev/null
}

cleanup() {
  drop_database
  rm -rf "${attachments_e2e_storage}"
  rm -rf apps/web/.next-attachments-e2e
}

trap cleanup EXIT
drop_database
docker exec internal-multitable-postgres-dev psql -v ON_ERROR_STOP=1 -U "${POSTGRES_USER}" -d postgres -c "CREATE DATABASE ${attachments_e2e_database};" >/dev/null
pnpm --filter @internal-multitable/api db:deploy
pnpm exec playwright test tests/e2e/attachments.spec.ts
