#!/usr/bin/env bash
set -euo pipefail

ROOT=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd -P)
start="$ROOT/start-server.sh"
deploy="$ROOT/deploy-server.sh"
restore="$ROOT/restore-server.sh"
compose="$ROOT/docker-compose.prod.yml"

grep -Fq 'start postgres api web nginx' "$start"
! grep -Eq 'up -d|--build|rm -f|run --rm|docker compose .* build' "$start"
grep -Fq 'run --rm --no-deps migrate' "$deploy"
grep -Fq 'run --rm --no-deps seed' "$deploy"
grep -Fq 'run --rm --no-deps storage-init' "$deploy"
grep -Fq 'run --rm --no-deps business-bootstrap' "$deploy"
grep -Fq 'start api web nginx' "$restore"
grep -Fq 'backup-tool.mjs" verify' "$restore"
! grep -Fq 'deploy-server.sh' "$restore"
! grep -Fq 'business-bootstrap: { condition: service_completed_successfully }' "$compose"
! grep -Fq 'storage-init: { condition: service_completed_successfully }' "$compose"
grep -Fq 'mkdtemp(path.join(extractionRoot, `${manifest.backupId}-`))' "$ROOT/scripts/backup/backup-tool.mjs"
grep -Fq 'private/restore-targets' "$ROOT/scripts/backup/backup-tool.mjs"

fixture=$(mktemp)
cleanup() { rm -f -- "$fixture"; }
trap cleanup EXIT
printf '%s\n' 'POSTGRES_PASSWORD=keep-this-secret' 'IMAGE_TAG=oldtag000000' 'WEB_ORIGIN=http://private.example' > "$fixture"
# shellcheck source=scripts/deployment/common.sh
source "$ROOT/scripts/deployment/common.sh"
deployment_sync_image_tag "$fixture" 0123456789ab
grep -Fxq 'POSTGRES_PASSWORD=keep-this-secret' "$fixture"
grep -Fxq 'IMAGE_TAG=0123456789ab' "$fixture"
grep -Fxq 'WEB_ORIGIN=http://private.example' "$fixture"

printf 'SERVER_LIFECYCLE_TEST=PASS\n'
