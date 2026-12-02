#!/usr/bin/env bash
set -euo pipefail

tables_fields_e2e_database="internal_multitable_tables_fields_e2e"

set -a
source .env
set +a

tables_fields_e2e_database_url="postgresql://${POSTGRES_USER}:${POSTGRES_PASSWORD}@${POSTGRES_HOST}:${POSTGRES_PORT}/${tables_fields_e2e_database}?schema=public"
tables_fields_e2e_suffix="$(openssl rand -hex 6)"

export DATABASE_URL="${tables_fields_e2e_database_url}"
export SESSION_SECRET="$(openssl rand -hex 32)"
export SESSION_COOKIE_NAME="imt_tables_fields_e2e"
export LOGIN_RATE_LIMIT_MAX=100
export LOGIN_RATE_LIMIT_WINDOW_MS=1000

export AUTH_E2E_NORMAL_USERNAME="auth_e2e_normal_${tables_fields_e2e_suffix}"
export AUTH_E2E_NORMAL_PASSWORD="Normal-$(openssl rand -hex 16)"
export AUTH_E2E_FORCED_USERNAME="auth_e2e_forced_${tables_fields_e2e_suffix}"
export AUTH_E2E_FORCED_PASSWORD="Current-$(openssl rand -hex 16)"
export AUTH_E2E_CHANGED_PASSWORD="Changed-$(openssl rand -hex 16)"

export ADMIN_E2E_ADMIN_USERNAME="admin_e2e_admin_${tables_fields_e2e_suffix}"
export ADMIN_E2E_ADMIN_PASSWORD="Admin-$(openssl rand -hex 16)"
export ADMIN_E2E_CREATED_USERNAME="admin_e2e_user_${tables_fields_e2e_suffix}"
export ADMIN_E2E_CREATED_DISPLAY_NAME="User administration E2E 用户"
export ADMIN_E2E_UPDATED_DISPLAY_NAME="User administration E2E 已更新"
export ADMIN_E2E_TEMP_PASSWORD="Temporary-$(openssl rand -hex 16)"
export ADMIN_E2E_CHANGED_PASSWORD="Changed-$(openssl rand -hex 16)"
export ADMIN_E2E_RESET_PASSWORD="Reset-$(openssl rand -hex 16)"
export ADMIN_E2E_TABLE_A_NAME="admin_e2e_table_a_${tables_fields_e2e_suffix}"
export ADMIN_E2E_TABLE_B_NAME="admin_e2e_table_b_${tables_fields_e2e_suffix}"

export TABLES_FIELDS_E2E_ADMIN_USERNAME="tables_fields_e2e_admin_${tables_fields_e2e_suffix}"
export TABLES_FIELDS_E2E_ADMIN_PASSWORD="Admin-$(openssl rand -hex 16)"
export TABLES_FIELDS_E2E_USERNAME="tables_fields_e2e_user_${tables_fields_e2e_suffix}"
export TABLES_FIELDS_E2E_DISPLAY_NAME="Tables and fields E2E 用户"
export TABLES_FIELDS_E2E_TEMP_PASSWORD="Temporary-$(openssl rand -hex 16)"
export TABLES_FIELDS_E2E_CHANGED_PASSWORD="Changed-$(openssl rand -hex 16)"
export TABLES_FIELDS_E2E_TABLE_NAME="Tables and fields E2E Table ${tables_fields_e2e_suffix}"

drop_database() {
  docker exec internal-multitable-postgres-dev \
    psql -v ON_ERROR_STOP=1 -U "${POSTGRES_USER}" -d postgres \
    -c "DROP DATABASE IF EXISTS ${tables_fields_e2e_database} WITH (FORCE);" >/dev/null
}

cleanup() {
  pnpm --filter @internal-multitable/api e2e:fixtures cleanup >/dev/null || true
  drop_database
}

trap cleanup EXIT
drop_database

docker exec internal-multitable-postgres-dev \
  psql -v ON_ERROR_STOP=1 -U "${POSTGRES_USER}" -d postgres \
  -c "CREATE DATABASE ${tables_fields_e2e_database};" >/dev/null

pnpm --filter @internal-multitable/api db:deploy
pnpm exec playwright test "$@"
