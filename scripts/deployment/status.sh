#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)
# shellcheck source=common.sh
source "$SCRIPT_DIR/common.sh"

deployment_load_environment

printf 'Internal Multitable Status\n\n'
printf 'API: '
deployment_status_service api || true
printf '\nWEB: '
deployment_status_service web || true
printf '\nDatabase: '
if deployment_database_available; then
  printf 'AVAILABLE\n'
else
  printf 'UNAVAILABLE\n'
fi
printf '\nURL:\n%s/login\n' "${PUBLIC_WEB_URL%/}"
