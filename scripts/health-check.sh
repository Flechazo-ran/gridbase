#!/usr/bin/env bash
set -u

ROOT=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)
# shellcheck source=scripts/deployment/common.sh
source "$ROOT/scripts/deployment/common.sh"
MODE=${HEALTH_CHECK_MODE:-auto}
ENV_FILE=${HEALTH_ENV_FILE:-}
COMPOSE_FILE=${HEALTH_COMPOSE_FILE:-$ROOT/docker-compose.prod.yml}
COMPOSE_ENV_FILE=${HEALTH_COMPOSE_ENV_FILE:-}
STATE_FILE=${HEALTH_STATE_FILE:-$ROOT/private/deployment-state.json}
PASS_COUNT=0
FAIL_COUNT=0

usage() {
  cat <<'EOF'
Usage: scripts/health-check.sh [--mode compose|standalone]

Environment overrides:
  HEALTH_CHECK_MODE       auto (default), compose, or standalone
  HEALTH_ENV_FILE         environment file for standalone checks
  HEALTH_COMPOSE_FILE     Compose file for compose checks
  HEALTH_COMPOSE_ENV_FILE Compose interpolation environment file
EOF
}

if [[ "${1:-}" == "--help" || "${1:-}" == "-h" ]]; then
  usage
  exit 0
fi
if [[ "${1:-}" == "--mode" ]]; then
  MODE=${2:-}
  shift 2
fi
if (( $# > 0 )); then
  echo "Usage error: unknown arguments. Use --help." >&2
  exit 2
fi

if [[ -z "$ENV_FILE" ]]; then
  if [[ "$MODE" == "compose" || ( "$MODE" == "auto" && -f "$COMPOSE_ENV_FILE" ) ]]; then
    ENV_FILE="$COMPOSE_ENV_FILE"
  else
    ENV_FILE=${DEPLOY_ENV_FILE:-$ROOT/.env.server}
  fi
fi

[[ -f "$ENV_FILE" ]] || { echo "FAIL environment file: file not found" >&2; exit 1; }
COMPOSE_ENV_FILE=${COMPOSE_ENV_FILE:-$ENV_FILE}

if [[ "$MODE" == "auto" ]]; then
  if [[ -f "$COMPOSE_ENV_FILE" && -f "$COMPOSE_FILE" ]]; then
    MODE=compose
  else
    MODE=standalone
  fi
fi
if [[ "$MODE" != "compose" && "$MODE" != "standalone" ]]; then
  echo "FAIL mode: use compose or standalone" >&2
  exit 2
fi
dotenv_or_default() { local value; value=$(deployment_dotenv_value "$ENV_FILE" "$1" 2>/dev/null || true); printf '%s' "${value:-${2:-}}"; }
image_tag_valid=true
if [[ "$MODE" == "compose" ]]; then
  image_tag=$(deployment_dotenv_value "$ENV_FILE" IMAGE_TAG 2>/dev/null || true)
  [[ "$image_tag" =~ ^[0-9a-f]{12}$ ]] || image_tag_valid=false
fi

COMPOSE_ARGS=(--env-file "$COMPOSE_ENV_FILE" -f "$COMPOSE_FILE")
POSTGRES_HOST=$(dotenv_or_default POSTGRES_HOST 127.0.0.1)
POSTGRES_PORT=$(dotenv_or_default POSTGRES_PORT 5432)
POSTGRES_DB=$(dotenv_or_default POSTGRES_DB)
POSTGRES_USER=$(dotenv_or_default POSTGRES_USER)
API_PORT=$(dotenv_or_default API_PORT 3101)
WEB_PORT=$(dotenv_or_default WEB_PORT 3100)
NGINX_PORT=$(dotenv_or_default NGINX_PORT 3100)
FILE_STORAGE_ROOT=$(dotenv_or_default FILE_STORAGE_ROOT "$ROOT/storage/attachments")
if [[ "$FILE_STORAGE_ROOT" != /* ]]; then
  FILE_STORAGE_ROOT="$ROOT/${FILE_STORAGE_ROOT#./}"
fi

report() {
  local state="$1"
  local label="$2"
  local detail="${3:-}"
  printf '%-22s %s' "$label" "$state"
  [[ -n "$detail" ]] && printf ' (%s)' "$detail"
  printf '\n'
  if [[ "$state" == "PASS" ]]; then
    PASS_COUNT=$((PASS_COUNT + 1))
  elif [[ "$state" == "FAIL" ]]; then
    FAIL_COUNT=$((FAIL_COUNT + 1))
  fi
}

has_command() { command -v "$1" >/dev/null 2>&1; }

compose() {
  docker compose "${COMPOSE_ARGS[@]}" "$@"
}

if [[ "$MODE" == "compose" && "$image_tag_valid" != true ]]; then
  report FAIL "Environment IMAGE_TAG" "missing or invalid"
fi

required_env_ok() {
  local key value
  for key in "$@"; do
    value=$(deployment_dotenv_value "$ENV_FILE" "$key" 2>/dev/null || true)
    if deployment_value_is_placeholder "$value"; then
      report FAIL "Environment $key" "missing or placeholder"
    else
      report PASS "Environment $key"
    fi
  done
}

http_ok() {
  has_command curl && curl --fail --silent --show-error --max-time 5 --output /dev/null "$1"
}

check_docker() {
  if ! has_command docker; then
    report FAIL "Docker" "docker command not found"
    return
  fi
  if docker info >/dev/null 2>&1; then
    report PASS "Docker"
  else
    report FAIL "Docker" "daemon unavailable"
  fi
}

check_deployment_state() {
  local expected api_tag web_tag api_container web_container api_image web_image
  if [[ "${HEALTH_PENDING_DEPLOY:-false}" == true ]]; then
    api_tag=$image_tag; web_tag=$(dotenv_or_default WEB_IMAGE_TAG "$image_tag")
  else
    if [[ ! -f "$STATE_FILE" ]]; then report FAIL "Deployment state" "missing"; return; fi
    expected=$(node -e 'const fs=require("fs");const s=JSON.parse(fs.readFileSync(process.argv[1],"utf8"));const w=s.webImageTag||s.imageTag;if(!/^[0-9a-f]{12}$/.test(s.imageTag)||!/^[0-9a-f]{12}$/.test(w))process.exit(2);process.stdout.write(s.imageTag+" "+w)' "$STATE_FILE" 2>/dev/null || true)
    read -r api_tag web_tag <<< "$expected"
    if [[ "$api_tag" != "$image_tag" || "$web_tag" != "$(dotenv_or_default WEB_IMAGE_TAG "$image_tag")" ]]; then report FAIL "Deployment state" "environment tag mismatch"; return; fi
  fi
  api_container=$(compose ps -q api 2>/dev/null || true); web_container=$(compose ps -q web 2>/dev/null || true)
  api_image=$([[ -n "$api_container" ]] && docker inspect --format '{{.Config.Image}}' "$api_container" 2>/dev/null || true)
  web_image=$([[ -n "$web_container" ]] && docker inspect --format '{{.Config.Image}}' "$web_container" 2>/dev/null || true)
  if [[ "$api_image" == *":$api_tag" && "$web_image" == *":$web_tag" ]]; then report PASS "Deployment state" "runtime images match"; else report FAIL "Deployment state" "runtime image mismatch"; fi
}

check_compose_postgres() {
  local container state health
  if ! container=$(compose ps -q postgres 2>/dev/null) || [[ -z "$container" ]]; then
    report FAIL "PostgreSQL" "Compose postgres container not found"
    return
  fi
  state=$(docker inspect --format '{{.State.Status}}' "$container" 2>/dev/null || true)
  health=$(docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}' "$container" 2>/dev/null || true)
  if [[ "$state" != "running" || ( "$health" != "healthy" && "$health" != "none" ) ]]; then
    report FAIL "PostgreSQL" "state=$state health=$health"
    return
  fi
  if compose exec -T postgres pg_isready -U "${POSTGRES_USER:-}" -d "${POSTGRES_DB:-}" >/dev/null 2>&1; then
    report PASS "PostgreSQL" "ready"
  else
    report FAIL "PostgreSQL" "pg_isready failed"
  fi
}

check_standalone_postgres() {
  if ! has_command pg_isready; then
    report FAIL "PostgreSQL" "pg_isready not found"
  elif pg_isready -h "$POSTGRES_HOST" -p "$POSTGRES_PORT" -U "${POSTGRES_USER:-}" -d "${POSTGRES_DB:-}" >/dev/null 2>&1; then
    report PASS "PostgreSQL" "ready"
  else
    report FAIL "PostgreSQL" "pg_isready failed"
  fi
}

check_api() {
  local url
  if [[ "$MODE" == "compose" ]]; then
    url="http://127.0.0.1:${API_PORT}/api/health"
  else
    url="http://127.0.0.1:${API_PORT}/api/health"
  fi
  if http_ok "$url"; then report PASS "API" "$url"; else report FAIL "API" "$url"; fi
}

check_web() {
  local url
  if [[ "$MODE" == "compose" ]]; then
    url="http://127.0.0.1:${NGINX_PORT}/login"
  else
    url="http://127.0.0.1:${WEB_PORT}/login"
  fi
  if http_ok "$url"; then report PASS "Web" "$url"; else report FAIL "Web" "$url"; fi
}

check_migrations() {
  local expected actual
  expected=$(find "$ROOT/apps/api/prisma/migrations" -mindepth 1 -maxdepth 1 -type d -print 2>/dev/null | wc -l | tr -d ' ')
  if [[ "$MODE" == "compose" ]]; then
    actual=$(compose exec -T postgres psql -At -U "${POSTGRES_USER:-}" -d "${POSTGRES_DB:-}" -c "SELECT count(*) FROM _prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL" 2>/dev/null | tr -d '[:space:]' || true)
  elif has_command psql; then
    actual=$(psql "${DATABASE_URL:-}" -At -c "SELECT count(*) FROM _prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL" 2>/dev/null | tr -d '[:space:]' || true)
  else
    report FAIL "Migrations" "psql not found"
    return
  fi
  if [[ "$actual" =~ ^[0-9]+$ && "$actual" == "$expected" ]]; then
    report PASS "Migrations" "$actual/$expected applied"
  else
    report FAIL "Migrations" "applied=${actual:-unknown}, expected=$expected"
  fi
}

check_storage() {
  if [[ "$MODE" == "compose" ]]; then
    if compose exec -T api sh -c 'test -d /data/attachments && test -d /data/attachments/.tmp && test -d /data/attachments/.purge && test -w /data/attachments' >/dev/null 2>&1; then
      report PASS "Attachment storage" "/data/attachments writable"
    else
      report FAIL "Attachment storage" "API container path unavailable or not writable"
    fi
  elif [[ -d "$FILE_STORAGE_ROOT" && -d "$FILE_STORAGE_ROOT/.tmp" && -d "$FILE_STORAGE_ROOT/.purge" && -w "$FILE_STORAGE_ROOT" ]]; then
    report PASS "Attachment storage" "$FILE_STORAGE_ROOT writable"
  else
    report FAIL "Attachment storage" "$FILE_STORAGE_ROOT missing or not writable"
  fi
}

printf 'Internal Multitable Health Check\nMode: %s\nEnvironment: %s\n\n' "$MODE" "$ENV_FILE"
if [[ "$MODE" == "compose" ]]; then
  required_env_ok POSTGRES_DB POSTGRES_USER POSTGRES_PASSWORD WEB_ORIGIN SESSION_SECRET
  check_docker
  if has_command docker && docker info >/dev/null 2>&1; then
    check_deployment_state
    check_compose_postgres
  else
    report FAIL "PostgreSQL" "Docker unavailable"
  fi
else
  required_env_ok POSTGRES_DB POSTGRES_USER POSTGRES_PASSWORD DATABASE_URL WEB_ORIGIN API_ORIGIN SESSION_SECRET FILE_STORAGE_ROOT
  report PASS "Docker" "not required in standalone mode"
  check_standalone_postgres
fi
check_api
check_web
check_migrations
check_storage

printf '\nSummary: PASS=%s FAIL=%s\n' "$PASS_COUNT" "$FAIL_COUNT"
if (( FAIL_COUNT > 0 )); then
  exit 1
fi
