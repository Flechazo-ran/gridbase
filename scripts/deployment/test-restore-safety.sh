#!/usr/bin/env bash
set -euo pipefail

ROOT=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd -P)
fixture=$(mktemp -d)
cleanup() { rm -rf -- "$fixture"; }
trap cleanup EXIT
mkdir -p "$fixture/bin" "$fixture/bundle"
printf '%s\n' \
  'POSTGRES_DB=gridbase_prod' \
  'POSTGRES_USER=gridbase' \
  'POSTGRES_PASSWORD=test-only' \
  'IMAGE_TAG=replace-with-release-image-tag' > "$fixture/.env.production"
printf '%s\n' 'services: {}' > "$fixture/docker-compose.prod.yml"
printf '%s\n' \
  '#!/usr/bin/env bash' \
  'set -euo pipefail' \
  'if [[ "${1:-}" == "info" ]]; then exit 0; fi' \
  'if [[ "${1:-}" == "compose" && " $* " == *" ps -q postgres "* ]]; then printf "%s\\n" postgres-fixture; exit 0; fi' \
  'if [[ "${1:-}" == "compose" && " $* " == *" config --format json "* ]]; then printf "%s\\n" '\''{"services":{"postgres":{"environment":{"POSTGRES_DB":"gridbase_prod"}},"api":{"environment":{"DATABASE_URL":"postgresql://gridbase:password@postgres:5432/gridbase_prod"},"volumes":[{"type":"volume","source":"attachments_data","target":"/data/attachments"}]}},"volumes":{"attachments_data":{"name":"production-attachments"}}}'\''; exit 0; fi' \
  'printf "unexpected docker command: %s\\n" "$*" >&2; exit 64' > "$fixture/bin/docker"
chmod +x "$fixture/bin/docker"

set +e
output=$(PATH="$fixture/bin:$PATH" \
  RESTORE_MODE=compose \
  RESTORE_ENV_FILE="$fixture/.env.production" \
  RESTORE_COMPOSE_FILE="$fixture/docker-compose.prod.yml" \
  RESTORE_COMPOSE_ENV_FILE="$fixture/.env.production" \
  RESTORE_TARGET_DB=gridbase \
  bash "$ROOT/scripts/restore.sh" "$fixture/bundle" 2>&1)
rc=$?
set -e

[[ $rc -ne 0 ]]
grep -Fq 'RESTORE_TARGET_DB_MISMATCH' <<<"$output"
grep -Fq 'requestedTargetDb=gridbase' <<<"$output"
grep -Fq 'configuredProductionDb=gridbase_prod' <<<"$output"
! grep -Eq 'pg_restore|dropdb|createdb' <<<"$output"

printf 'RESTORE_SAFETY_TEST=PASS\n'
