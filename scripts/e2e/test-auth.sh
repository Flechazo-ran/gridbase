#!/usr/bin/env bash
set -euo pipefail

set -a
source .env
set +a

auth_e2e_suffix="$(openssl rand -hex 6)"
export AUTH_E2E_NORMAL_USERNAME="auth_e2e_normal_${auth_e2e_suffix}"
export AUTH_E2E_NORMAL_PASSWORD="Normal-$(openssl rand -hex 16)"
export AUTH_E2E_FORCED_USERNAME="auth_e2e_forced_${auth_e2e_suffix}"
export AUTH_E2E_FORCED_PASSWORD="Current-$(openssl rand -hex 16)"
export AUTH_E2E_CHANGED_PASSWORD="Changed-$(openssl rand -hex 16)"
export ADMIN_E2E_ADMIN_USERNAME="admin_e2e_admin_${auth_e2e_suffix}"
export ADMIN_E2E_ADMIN_PASSWORD="Admin-$(openssl rand -hex 16)"
export ADMIN_E2E_CREATED_USERNAME="admin_e2e_user_${auth_e2e_suffix}"
export ADMIN_E2E_CREATED_DISPLAY_NAME="User administration E2E 用户"
export ADMIN_E2E_UPDATED_DISPLAY_NAME="User administration E2E 已更新"
export ADMIN_E2E_TEMP_PASSWORD="Temporary-$(openssl rand -hex 16)"
export ADMIN_E2E_CHANGED_PASSWORD="Changed-$(openssl rand -hex 16)"
export ADMIN_E2E_RESET_PASSWORD="Reset-$(openssl rand -hex 16)"
export ADMIN_E2E_TABLE_A_NAME="admin_e2e_table_a_${auth_e2e_suffix}"
export ADMIN_E2E_TABLE_B_NAME="admin_e2e_table_b_${auth_e2e_suffix}"
export LOGIN_RATE_LIMIT_MAX=100
export LOGIN_RATE_LIMIT_WINDOW_MS=1000

cleanup() {
  pnpm --filter @internal-multitable/api e2e:fixtures cleanup >/dev/null || true
}

trap cleanup EXIT
pnpm exec playwright test "$@"
