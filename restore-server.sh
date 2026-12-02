#!/usr/bin/env bash
set -euo pipefail

PROJECT_DIR="${PROJECT_DIR:-/opt/internal-multitable}"
BUNDLE="${1:-}"
REPLACE=false
CONFIRMATION="${RESTORE_CONFIRMATION:-}"
if [[ -z "$BUNDLE" ]]; then
  echo "Usage: ./restore-server.sh <backup-directory> [--replace --confirm <backupId>]" >&2
  exit 2
fi
if [[ "$BUNDLE" != /* ]]; then
  BUNDLE="$(cd -- "$(dirname -- "$BUNDLE")" && pwd -P)/$(basename -- "$BUNDLE")"
fi
shift
while (( $# > 0 )); do
  case "$1" in
    --replace) REPLACE=true; shift ;;
    --confirm)
      [[ $# -ge 2 ]] || { echo "--confirm requires a backupId" >&2; exit 2; }
      CONFIRMATION="$2"
      shift 2
      ;;
    *) echo "Usage: ./restore-server.sh <backup-directory> [--replace --confirm <backupId>]" >&2; exit 2 ;;
  esac
done

cd "$PROJECT_DIR"
[[ -d "$BUNDLE" ]] || { echo "错误：备份目录不存在：$BUNDLE" >&2; exit 1; }
command -v node >/dev/null 2>&1 || { echo "错误：未找到 Node.js" >&2; exit 1; }
backup_id=$(node -e 'const fs=require("fs"); const value=JSON.parse(fs.readFileSync(process.argv[1], "utf8")); if (typeof value.backupId !== "string" || !value.backupId) process.exit(2); process.stdout.write(value.backupId);' "$BUNDLE/manifest.json")
[[ "$CONFIRMATION" == "$backup_id" ]] || { echo "错误：必须显式确认 backupId：$backup_id" >&2; exit 1; }

ENV_FILE="${RESTORE_ENV_FILE:-$PROJECT_DIR/.env.production}"
COMPOSE_FILE="${RESTORE_COMPOSE_FILE:-$PROJECT_DIR/docker-compose.prod.yml}"
# shellcheck source=scripts/deployment/common.sh
source "$PROJECT_DIR/scripts/deployment/common.sh"
compose=(docker compose --env-file "$ENV_FILE" -f "$COMPOSE_FILE")
"${compose[@]}" start postgres
for attempt in $(seq 1 30); do
  pg_container=$("${compose[@]}" ps -q postgres)
  if [[ -n "$pg_container" ]] && "${compose[@]}" exec -T postgres pg_isready -U "${POSTGRES_USER:?POSTGRES_USER is required}" -d "${POSTGRES_DB:?POSTGRES_DB is required}" >/dev/null 2>&1; then break; fi
  if [[ "$attempt" == 30 ]]; then echo "错误：PostgreSQL 未就绪" >&2; exit 1; fi
  sleep 1
done
BACKUP_ROOT="$(dirname -- "$BUNDLE")" \
BACKUP_DATABASE_CONTAINER="$pg_container" \
BACKUP_DATABASE_NAME="${POSTGRES_DB:?POSTGRES_DB is required}" \
BACKUP_DATABASE_USER="${POSTGRES_USER:?POSTGRES_USER is required}" \
node "$PROJECT_DIR/scripts/backup/backup-tool.mjs" verify "$BUNDLE" >/dev/null
"${compose[@]}" stop api web nginx

restore_env=(
  RESTORE_CONFIRMATION="$CONFIRMATION"
  RESTORE_ENV_FILE="$ENV_FILE"
  RESTORE_COMPOSE_FILE="$COMPOSE_FILE"
  RESTORE_COMPOSE_ENV_FILE="$ENV_FILE"
)
if [[ "$REPLACE" == true ]]; then restore_env+=(RESTORE_REPLACE_EXISTING="$CONFIRMATION"); fi
if ! env "${restore_env[@]}" bash "$PROJECT_DIR/scripts/restore.sh" "$BUNDLE"; then
  echo "恢复失败：长期服务保持停止，请检查日志后重试。" >&2
  exit 1
fi

"${compose[@]}" start api web nginx
deployment_wait_for_compose_health "$PROJECT_DIR/scripts/health-check.sh" "$ENV_FILE" "$COMPOSE_FILE"
"${compose[@]}" ps -a
