#!/usr/bin/env bash
set -euo pipefail

trash_audit_e2e_database="internal_multitable_trash_audit_e2e"
trash_audit_e2e_api_port="${TEST_E2E_API_PORT:-3051}"
trash_audit_e2e_web_port="${TEST_E2E_WEB_PORT:-3050}"
trash_audit_e2e_storage="$(mktemp -d /private/tmp/internal_multitable_trash_audit_e2e_storage.XXXXXX)"
set -a
source .env
set +a

export API_PORT="${trash_audit_e2e_api_port}"
export WEB_PORT="${trash_audit_e2e_web_port}"
export API_ORIGIN="http://localhost:${API_PORT}"
export WEB_ORIGIN="http://localhost:${WEB_PORT}"
export NEXT_DIST_DIR=".next-trash_audit-e2e"
export TEST_E2E_API_PORT="${API_PORT}"
export TEST_E2E_WEB_PORT="${WEB_PORT}"
export TEST_E2E_API_ORIGIN="${API_ORIGIN}"
export TEST_E2E_WEB_ORIGIN="${WEB_ORIGIN}"
export DATABASE_URL="postgresql://${POSTGRES_USER}:${POSTGRES_PASSWORD}@${POSTGRES_HOST}:${POSTGRES_PORT}/${trash_audit_e2e_database}?schema=public"
export FILE_STORAGE_ROOT="${trash_audit_e2e_storage}"
export SESSION_SECRET="$(openssl rand -hex 32)"
export SESSION_COOKIE_NAME="imt_trash_audit_e2e"
export LOGIN_RATE_LIMIT_MAX=100
export LOGIN_RATE_LIMIT_WINDOW_MS=1000
export TEST_E2E_DISPOSABLE_DATABASE=true

trash_audit_e2e_suffix="$(openssl rand -hex 6)"
trash_audit_e2e_admin_password="Admin-$(openssl rand -hex 16)"
export TRASH_AUDIT_E2E_SUFFIX="${trash_audit_e2e_suffix}"
export TRASH_AUDIT_E2E_ADMIN_USERNAME="trash_audit_admin_${trash_audit_e2e_suffix}"
export TRASH_AUDIT_E2E_ADMIN_PASSWORD="${trash_audit_e2e_admin_password}"
export AUTH_E2E_NORMAL_USERNAME="trash_audit_normal_${trash_audit_e2e_suffix}"
export AUTH_E2E_NORMAL_PASSWORD="Normal-$(openssl rand -hex 16)"
export AUTH_E2E_FORCED_USERNAME="trash_audit_forced_${trash_audit_e2e_suffix}"
export AUTH_E2E_FORCED_PASSWORD="Current-$(openssl rand -hex 16)"
export ADMIN_E2E_ADMIN_USERNAME="${TRASH_AUDIT_E2E_ADMIN_USERNAME}"
export ADMIN_E2E_ADMIN_PASSWORD="${trash_audit_e2e_admin_password}"
export ADMIN_E2E_CREATED_USERNAME="trash_audit_created_${trash_audit_e2e_suffix}"
export ADMIN_E2E_TABLE_A_NAME="trash_audit_legacy_a_${trash_audit_e2e_suffix}"
export ADMIN_E2E_TABLE_B_NAME="trash_audit_legacy_b_${trash_audit_e2e_suffix}"
export TABLES_FIELDS_E2E_ADMIN_USERNAME="trash_audit_tables_fields_admin_${trash_audit_e2e_suffix}"
export TABLES_FIELDS_E2E_ADMIN_PASSWORD="Admin-$(openssl rand -hex 16)"
export TABLES_FIELDS_E2E_USERNAME="trash_audit_tables_fields_user_${trash_audit_e2e_suffix}"
export TABLES_FIELDS_E2E_TABLE_NAME="trash_audit_tables_fields_${trash_audit_e2e_suffix}"

drop_database() {
  docker exec internal-multitable-postgres-dev psql -v ON_ERROR_STOP=1 -U "${POSTGRES_USER}" -d postgres -c "DROP DATABASE IF EXISTS ${trash_audit_e2e_database} WITH (FORCE);" >/dev/null
}

cleanup() {
  drop_database
  rm -rf "${trash_audit_e2e_storage}"
  rm -rf apps/web/.next-trash_audit-e2e
}

trap cleanup EXIT
drop_database
docker exec internal-multitable-postgres-dev psql -v ON_ERROR_STOP=1 -U "${POSTGRES_USER}" -d postgres -c "CREATE DATABASE ${trash_audit_e2e_database};" >/dev/null
pnpm --filter @internal-multitable/api db:deploy
pnpm exec playwright test tests/e2e/trash-audit.spec.ts
