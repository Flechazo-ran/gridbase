#!/usr/bin/env bash
set -euo pipefail

grid_e2e_database="internal_multitable_grid_e2e"

set -a
source .env
set +a

grid_e2e_database_url="postgresql://${POSTGRES_USER}:${POSTGRES_PASSWORD}@${POSTGRES_HOST}:${POSTGRES_PORT}/${grid_e2e_database}?schema=public"
grid_e2e_suffix="$(openssl rand -hex 6)"

export DATABASE_URL="${grid_e2e_database_url}"
export SESSION_SECRET="$(openssl rand -hex 32)"
export SESSION_COOKIE_NAME="imt_grid_e2e"
export LOGIN_RATE_LIMIT_MAX=100
export LOGIN_RATE_LIMIT_WINDOW_MS=1000

export AUTH_E2E_NORMAL_USERNAME="auth_e2e_normal_${grid_e2e_suffix}"
export AUTH_E2E_NORMAL_PASSWORD="Normal-$(openssl rand -hex 16)"
export AUTH_E2E_FORCED_USERNAME="auth_e2e_forced_${grid_e2e_suffix}"
export AUTH_E2E_FORCED_PASSWORD="Current-$(openssl rand -hex 16)"
export AUTH_E2E_CHANGED_PASSWORD="Changed-$(openssl rand -hex 16)"

export ADMIN_E2E_ADMIN_USERNAME="admin_e2e_admin_${grid_e2e_suffix}"
export ADMIN_E2E_ADMIN_PASSWORD="Admin-$(openssl rand -hex 16)"
export ADMIN_E2E_CREATED_USERNAME="admin_e2e_user_${grid_e2e_suffix}"
export ADMIN_E2E_CREATED_DISPLAY_NAME="User administration E2E 用户"
export ADMIN_E2E_UPDATED_DISPLAY_NAME="User administration E2E 已更新"
export ADMIN_E2E_TEMP_PASSWORD="Temporary-$(openssl rand -hex 16)"
export ADMIN_E2E_CHANGED_PASSWORD="Changed-$(openssl rand -hex 16)"
export ADMIN_E2E_RESET_PASSWORD="Reset-$(openssl rand -hex 16)"
export ADMIN_E2E_TABLE_A_NAME="admin_e2e_table_a_${grid_e2e_suffix}"
export ADMIN_E2E_TABLE_B_NAME="admin_e2e_table_b_${grid_e2e_suffix}"

export TABLES_FIELDS_E2E_ADMIN_USERNAME="tables_fields_e2e_admin_${grid_e2e_suffix}"
export TABLES_FIELDS_E2E_ADMIN_PASSWORD="Admin-$(openssl rand -hex 16)"
export TABLES_FIELDS_E2E_USERNAME="tables_fields_e2e_user_${grid_e2e_suffix}"
export TABLES_FIELDS_E2E_DISPLAY_NAME="Tables and fields E2E 用户"
export TABLES_FIELDS_E2E_TEMP_PASSWORD="Temporary-$(openssl rand -hex 16)"
export TABLES_FIELDS_E2E_CHANGED_PASSWORD="Changed-$(openssl rand -hex 16)"
export TABLES_FIELDS_E2E_TABLE_NAME="Tables and fields E2E Table ${grid_e2e_suffix}"

export RECORDS_E2E_ADMIN_USERNAME="records_e2e_admin_${grid_e2e_suffix}"
export RECORDS_E2E_ADMIN_PASSWORD="Admin-$(openssl rand -hex 16)"
export RECORDS_E2E_EDIT_USERNAME="records_e2e_edit_${grid_e2e_suffix}"
export RECORDS_E2E_VIEW_USERNAME="records_e2e_view_${grid_e2e_suffix}"
export RECORDS_E2E_MANAGE_USERNAME="records_e2e_manage_${grid_e2e_suffix}"
export RECORDS_E2E_USER_PASSWORD="User-$(openssl rand -hex 16)"
export RECORDS_E2E_TABLE_NAME="Records E2E Table ${grid_e2e_suffix}"

export GRID_E2E_ADMIN_USERNAME="grid_e2e_admin_${grid_e2e_suffix}"
export GRID_E2E_ADMIN_PASSWORD="Admin-$(openssl rand -hex 16)"
export GRID_E2E_VIEW_USERNAME="grid_e2e_view_${grid_e2e_suffix}"
export GRID_E2E_EDIT_USERNAME="grid_e2e_edit_${grid_e2e_suffix}"
export GRID_E2E_MANAGE_USERNAME="grid_e2e_manage_${grid_e2e_suffix}"
export GRID_E2E_USER_PASSWORD="User-$(openssl rand -hex 16)"
export GRID_E2E_TABLE_NAME="Data grid E2E Grid ${grid_e2e_suffix}"
export GRID_E2E_NONE_TABLE_NAME="Data grid Hidden ${grid_e2e_suffix}"

drop_database() {
  docker exec internal-multitable-postgres-dev \
    psql -v ON_ERROR_STOP=1 -U "${POSTGRES_USER}" -d postgres \
    -c "DROP DATABASE IF EXISTS ${grid_e2e_database} WITH (FORCE);" >/dev/null
}

cleanup() {
  pnpm --filter @internal-multitable/api e2e:fixtures cleanup >/dev/null || true
  drop_database
}

trap cleanup EXIT
drop_database

docker exec internal-multitable-postgres-dev \
  psql -v ON_ERROR_STOP=1 -U "${POSTGRES_USER}" -d postgres \
  -c "CREATE DATABASE ${grid_e2e_database};" >/dev/null

pnpm --filter @internal-multitable/api db:deploy
pnpm exec playwright test "$@"
