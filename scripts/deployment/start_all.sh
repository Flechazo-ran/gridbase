#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)
# shellcheck source=common.sh
source "$SCRIPT_DIR/common.sh"

deployment_load_environment

printf 'Checking database...\n'
if ! deployment_database_available; then
  deployment_error "database is unavailable; API and web were not started."
  exit 1
fi
printf 'Database available\n\n'

"$SCRIPT_DIR/start_api.sh"
"$SCRIPT_DIR/start_web.sh"

printf '\nInternal Multitable is available at:\n%s/login\n' "${PUBLIC_WEB_URL%/}"
