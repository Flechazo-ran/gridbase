#!/usr/bin/env bash
set -euo pipefail

ROOT=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)
MODE=${BACKUP_MODE:-auto}
BACKUP_ROOT=${BACKUP_ROOT:-$ROOT/private/backups/production}

# shellcheck source=scripts/deployment/common.sh
source "$ROOT/scripts/deployment/common.sh"
deployment_export_image_tag "$ROOT"
command -v docker >/dev/null 2>&1 || { echo "FAIL: docker command not found" >&2; exit 1; }
docker info >/dev/null 2>&1 || { echo "FAIL: Docker daemon unavailable" >&2; exit 1; }


if [[ "$MODE" == "auto" ]]; then
  production_env=${BACKUP_ENV_FILE:-$ROOT/.env.production}
  production_compose=${BACKUP_COMPOSE_FILE:-$ROOT/docker-compose.prod.yml}
  if [[ -f "$production_env" ]] && [[ -f "$production_compose" ]]; then
    production_args=(--env-file "$production_env" -f "$production_compose")
    if [[ -n "$(docker compose "${production_args[@]}" ps -q postgres)" ]] && [[ -n "$(docker compose "${production_args[@]}" ps -q api)" ]]; then
      MODE=compose
    fi
  fi
  if [[ "$MODE" == "auto" ]] && [[ -f "$ROOT/.env" ]]; then
    MODE=local
  fi
fi

case "$MODE" in
  compose)
    ENV_FILE=${BACKUP_ENV_FILE:-$ROOT/.env.production}
    COMPOSE_FILE=${BACKUP_COMPOSE_FILE:-$ROOT/docker-compose.prod.yml}
    COMPOSE_ENV_FILE=${BACKUP_COMPOSE_ENV_FILE:-$ENV_FILE}
    [[ -f "$ENV_FILE" ]] || { echo "FAIL: environment file not found: $ENV_FILE" >&2; exit 1; }
    deployment_load_dotenv_file "$ENV_FILE"
    compose_args=(--env-file "$COMPOSE_ENV_FILE" -f "$COMPOSE_FILE")
    pg_container=$(docker compose "${compose_args[@]}" ps -q postgres)
    api_container=$(docker compose "${compose_args[@]}" ps -q api)
    if [[ -z "$pg_container" || -z "$api_container" ]]; then
      echo "FAIL: Compose postgres and api containers must be running before backup." >&2
      exit 1
    fi
    attachment_volume=${BACKUP_ATTACHMENT_VOLUME:-}
    if [[ -z "$attachment_volume" ]]; then
      attachment_volume=$(docker inspect --format '{{range .Mounts}}{{if eq .Destination "/data/attachments"}}{{.Name}}{{end}}{{end}}' "$api_container")
    fi
    [[ -n "$attachment_volume" ]] || { echo "FAIL: could not resolve the Compose attachment volume; set BACKUP_ATTACHMENT_VOLUME." >&2; exit 1; }
    export BACKUP_COMPOSE_FILE="$COMPOSE_FILE"
    export BACKUP_COMPOSE_ENV_FILE="$COMPOSE_ENV_FILE"
    export BACKUP_ATTACHMENT_VOLUME="$attachment_volume"
    ;;
  local)
    ENV_FILE=${BACKUP_ENV_FILE:-$ROOT/.env}
    COMPOSE_FILE=${BACKUP_COMPOSE_FILE:-$ROOT/docker-compose.dev.yml}
    [[ -f "$ENV_FILE" ]] || { echo "FAIL: environment file not found: $ENV_FILE" >&2; exit 1; }
    [[ -f "$COMPOSE_FILE" ]] || { echo "FAIL: Compose file not found: $COMPOSE_FILE" >&2; exit 1; }
    deployment_load_dotenv_file "$ENV_FILE"
    pg_container=$(docker compose --env-file "$ENV_FILE" -f "$COMPOSE_FILE" ps -q postgres)
    [[ -n "$pg_container" ]] || { echo "FAIL: local PostgreSQL container must be running before backup." >&2; exit 1; }
    attachment_root=${FILE_STORAGE_ROOT:-storage/attachments}
    if [[ "$attachment_root" != /* ]]; then attachment_root="$ROOT/$attachment_root"; fi
    export BACKUP_ATTACHMENT_ROOT="$attachment_root"
    ;;
  *)
    echo "FAIL: BACKUP_MODE must be auto, compose, or local." >&2
    exit 2
    ;;
esac

export BACKUP_ROOT
export BACKUP_DATABASE_CONTAINER="$pg_container"
export BACKUP_DATABASE_NAME="${POSTGRES_DB:?POSTGRES_DB is required}"
export BACKUP_DATABASE_USER="${POSTGRES_USER:?POSTGRES_USER is required}"

exec node "$ROOT/scripts/backup/backup-tool.mjs" create "$@"
