#!/usr/bin/env bash
set -euo pipefail

ROOT=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd -P)
fixture=$(mktemp -d)
cleanup() { rm -rf -- "$fixture"; }
trap cleanup EXIT
mkdir -p "$fixture/bin" "$fixture/bundle"
printf '%s\n' \
  'POSTGRES_DB=internal_multitable_prod' \
  'POSTGRES_USER=internal_multitable' \
  'POSTGRES_PASSWORD=test-only' \
  'IMAGE_TAG=replace-with-release-image-tag' > "$fixture/.env.production"
printf '%s\n' 'services: {}' > "$fixture/docker-compose.prod.yml"
printf '%s\n' \
  '#!/usr/bin/env bash' \
  'set -euo pipefail' \
  'if [[ "${1:-}" == "info" ]]; then exit 0; fi' \
  'if [[ "${1:-}" == "compose" && " $* " == *" ps -q postgres "* ]]; then printf "%s\\n" postgres-fixture; exit 0; fi' \
  'if [[ "${1:-}" == "compose" && " $* " == *" config --format json "* ]]; then printf "%s\\n" '\''{"services":{"postgres":{"environment":{"POSTGRES_DB":"internal_multitable_prod"}},"api":{"environment":{"DATABASE_URL":"postgresql://internal_multitable:password@postgres:5432/internal_multitable_prod"},"volumes":[{"type":"volume","source":"attachments_data","target":"/data/attachments"}]}},"volumes":{"attachments_data":{"name":"production-attachments"}}}'\''; exit 0; fi' \
  'printf "unexpected docker command: %s\\n" "$*" >&2; exit 64' > "$fixture/bin/docker"
chmod +x "$fixture/bin/docker"

set +e
output=$(PATH="$fixture/bin:$PATH" \
  RESTORE_MODE=compose \
  RESTORE_ENV_FILE="$fixture/.env.production" \
  RESTORE_COMPOSE_FILE="$fixture/docker-compose.prod.yml" \
  RESTORE_COMPOSE_ENV_FILE="$fixture/.env.production" \
  RESTORE_TARGET_DB=internal_multitable \
  bash "$ROOT/scripts/restore.sh" "$fixture/bundle" 2>&1)
rc=$?
set -e

[[ $rc -ne 0 ]]
grep -Fq 'RESTORE_TARGET_DB_MISMATCH' <<<"$output"
grep -Fq 'requestedTargetDb=internal_multitable' <<<"$output"
grep -Fq 'configuredProductionDb=internal_multitable_prod' <<<"$output"
! grep -Eq 'pg_restore|dropdb|createdb' <<<"$output"

printf 'RESTORE_SAFETY_TEST=PASS\n'
