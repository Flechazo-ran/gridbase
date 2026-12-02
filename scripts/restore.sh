#!/usr/bin/env bash
set -euo pipefail

ROOT=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)
MODE=${RESTORE_MODE:-compose}
BUNDLE=${1:-}

if [[ -z "$BUNDLE" ]]; then
  echo "Usage: RESTORE_CONFIRMATION=<backup-id> scripts/restore.sh <bundle>" >&2
  exit 2
fi
# shellcheck source=scripts/deployment/common.sh
source "$ROOT/scripts/deployment/common.sh"
deployment_export_image_tag "$ROOT"
command -v docker >/dev/null 2>&1 || { echo "FAIL: docker command not found" >&2; exit 1; }
docker info >/dev/null 2>&1 || { echo "FAIL: Docker daemon unavailable" >&2; exit 1; }

case "$MODE" in
  compose)
    ENV_FILE=${RESTORE_ENV_FILE:-$ROOT/.env.production}
    COMPOSE_FILE=${RESTORE_COMPOSE_FILE:-$ROOT/docker-compose.prod.yml}
    COMPOSE_ENV_FILE=${RESTORE_COMPOSE_ENV_FILE:-$ENV_FILE}
    [[ -f "$ENV_FILE" ]] || { echo "FAIL: environment file not found: $ENV_FILE" >&2; exit 1; }
    deployment_load_dotenv_file "$ENV_FILE"
    compose_args=(--env-file "$COMPOSE_ENV_FILE" -f "$COMPOSE_FILE")
    pg_container=$(docker compose "${compose_args[@]}" ps -q postgres)
    [[ -n "$pg_container" ]] || { echo "FAIL: Compose postgres must be running before restore." >&2; exit 1; }
    config_json=$(docker compose "${compose_args[@]}" config --format json)
    configured_production_db=$(printf '%s' "$config_json" | node "$ROOT/scripts/deployment/production-config.mjs" database)
    configured_attachment_volume=$(printf '%s' "$config_json" | node "$ROOT/scripts/deployment/production-config.mjs" attachment-volume)
    requested_target_db=${RESTORE_TARGET_DB:-}
    if [[ -n "$requested_target_db" && "$requested_target_db" != "$configured_production_db" ]]; then
      printf '%s\n' "FAIL: RESTORE_TARGET_DB_MISMATCH" "requestedTargetDb=$requested_target_db" "configuredProductionDb=$configured_production_db" "envFile=$ENV_FILE" "composeFile=$COMPOSE_FILE" >&2
      exit 1
    fi
    RESTORE_TARGET_DB=$configured_production_db
    export RESTORE_TARGET_DB
    if [[ -n "${RESTORE_TARGET_ATTACHMENT_VOLUME:-}" && "$RESTORE_TARGET_ATTACHMENT_VOLUME" != "$configured_attachment_volume" ]]; then
      printf '%s\n' "FAIL: RESTORE_TARGET_ATTACHMENT_VOLUME_MISMATCH" "requestedAttachmentVolume=$RESTORE_TARGET_ATTACHMENT_VOLUME" "configuredAttachmentVolume=$configured_attachment_volume" >&2
      exit 1
    fi
    RESTORE_TARGET_ATTACHMENT_VOLUME=$configured_attachment_volume
    export RESTORE_TARGET_ATTACHMENT_VOLUME
    ;;
  container)
    ENV_FILE=${RESTORE_ENV_FILE:-$ROOT/.env.server}
    [[ -f "$ENV_FILE" ]] || { echo "FAIL: environment file not found: $ENV_FILE" >&2; exit 1; }
    deployment_load_dotenv_file "$ENV_FILE"
    pg_container=${RESTORE_DATABASE_CONTAINER:-}
    [[ -n "$pg_container" ]] || { echo "FAIL: RESTORE_DATABASE_CONTAINER is required in container mode." >&2; exit 1; }
    docker inspect --format '{{.State.Running}}' "$pg_container" | grep -qx true || { echo "FAIL: restore database container is not running: $pg_container" >&2; exit 1; }
    ;;
  *)
    echo "FAIL: RESTORE_MODE must be compose or container." >&2
    exit 2
    ;;
esac

bundle_abs=$(cd -- "$(dirname -- "$BUNDLE")" && pwd -P)/$(basename -- "$BUNDLE")
bundle_parent=$(dirname -- "$bundle_abs")
export BACKUP_ROOT="$bundle_parent"
export BACKUP_DATABASE_CONTAINER="$pg_container"
export BACKUP_DATABASE_NAME="${POSTGRES_DB:?POSTGRES_DB is required}"
export BACKUP_DATABASE_USER="${POSTGRES_USER:?POSTGRES_USER is required}"

exec node "$ROOT/scripts/backup/backup-tool.mjs" restore "$bundle_abs"
