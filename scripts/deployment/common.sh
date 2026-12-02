#!/usr/bin/env bash
set -euo pipefail

DEPLOY_ROOT=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd -P)
DEPLOY_ENV_FILE=${DEPLOY_ENV_FILE:-"$DEPLOY_ROOT/.env.server"}
DEPLOY_LOG_DIR=${DEPLOY_LOG_DIR:-"$DEPLOY_ROOT/logs"}
DEPLOY_PID_DIR=${DEPLOY_PID_DIR:-"$DEPLOY_ROOT/pids"}
DEPLOY_START_TIMEOUT_SECONDS=${DEPLOY_START_TIMEOUT_SECONDS:-60}

deployment_error() {
  printf 'Error: %s\n' "$*" >&2
}

deployment_service_label() {
  case "$1" in
    api) printf 'API' ;;
    web) printf 'WEB' ;;
    *) printf '%s' "$1" ;;
  esac
}

# Load simple dotenv KEY=value entries without evaluating their values as shell.
# Production display names may legitimately contain spaces, so `source .env` is
# not safe for this project's environment files.
deployment_load_dotenv_file() {
  local env_file="$1"
  local line key value first last

  if [[ ! -f "$env_file" ]]; then
    deployment_error "environment file not found: $env_file"
    return 1
  fi

  while IFS= read -r line || [[ -n "$line" ]]; do
    line=${line%$'\r'}
    [[ "$line" =~ ^[[:space:]]*$ || "$line" =~ ^[[:space:]]*# ]] && continue

    if [[ ! "$line" =~ ^([A-Za-z_][A-Za-z0-9_]*)=(.*)$ ]]; then
      deployment_error "invalid environment assignment in $env_file: $line"
      return 1
    fi

    key=${BASH_REMATCH[1]}
    value=${BASH_REMATCH[2]}
    if (( ${#value} >= 2 )); then
      first=${value:0:1}
      last=${value:${#value}-1:1}
      if [[ ( "$first" == '"' && "$last" == '"' ) || ( "$first" == "'" && "$last" == "'" ) ]]; then
        value=${value:1:${#value}-2}
      fi
    fi
    printf -v "$key" '%s' "$value"
    export "$key"
  done < "$env_file"
}

# Read one dotenv value without evaluating the file or exposing the value.
deployment_dotenv_value() {
  local env_file="$1" key="$2" line value first last
  [[ -f "$env_file" ]] || return 1
  while IFS= read -r line || [[ -n "$line" ]]; do
    line=${line%$'\r'}
    [[ "$line" =~ ^[[:space:]]*$ || "$line" =~ ^[[:space:]]*# ]] && continue
    if [[ "$line" =~ ^[[:space:]]*${key}= ]]; then
      value=${line#*=}
      value=${value##[[:space:]]}
      if (( ${#value} >= 2 )); then
        first=${value:0:1}; last=${value:${#value}-1:1}
        if [[ ( "$first" == '"' && "$last" == '"' ) || ( "$first" == "'" && "$last" == "'" ) ]]; then
          value=${value:1:${#value}-2}
        fi
      fi
      printf '%s' "$value"
      return 0
    fi
  done < "$env_file"
  return 1
}

deployment_value_is_placeholder() {
  local value=${1:-}
  [[ -z "$value" ]] && return 0
  local normalized
  normalized=$(printf '%s' "$value" | tr '[:upper:]' '[:lower:]')
  case "$normalized" in
    change-me|changeme|replace-me|replace-with-*|your-password|your-secret|your_*|example|example-*|password|secret|postgres-password|session-secret)
      return 0 ;;
    *) return 1 ;;
  esac
}

deployment_require_dotenv_value() {
  local env_file="$1" key="$2" value
  value=$(deployment_dotenv_value "$env_file" "$key" 2>/dev/null || true)
  if deployment_value_is_placeholder "$value"; then
    deployment_error "$key must be set to a non-placeholder value in $env_file."
    return 1
  fi
  printf '%s' "$value"
}

deployment_reset_plan() {
  web=false
  api=false
  migrate=false
  bootstrap=false
  storage=false
  seed=false
}

deployment_classify_changed_file() {
  local file="$1"
  case "$file" in
    apps/web/**) web=true ;;
    apps/api/prisma/**) api=true; migrate=true ;;
    apps/api/**) api=true; [[ "$file" == apps/api/src/bootstrap/** ]] && bootstrap=true ;;
    packages/shared/**|packages/formula-engine/**|business-configs/**|package.json|pnpm-lock.yaml|pnpm-workspace.yaml|tsconfig.base.json|apps/api/Dockerfile|apps/web/Dockerfile|.dockerignore)
      web=true; api=true ;;
  esac
  return 0
}

deployment_load_environment() {
  if [[ ! -f "$DEPLOY_ENV_FILE" ]]; then
    deployment_error "server environment file not found: $DEPLOY_ENV_FILE"
    deployment_error "copy .env.server.example to .env.server and configure it first."
    return 1
  fi

  deployment_load_dotenv_file "$DEPLOY_ENV_FILE"

  : "${NODE_ENV:=production}"
  : "${WEB_PORT:=3100}"
  : "${API_PORT:=3101}"
  : "${PUBLIC_WEB_URL:=http://localhost:${WEB_PORT}}"
  : "${PUBLIC_API_URL:=http://localhost:${API_PORT}}"
  : "${WEB_ORIGIN:=$PUBLIC_WEB_URL}"
  : "${API_ORIGIN:=http://127.0.0.1:${API_PORT}}"
  export NODE_ENV WEB_PORT API_PORT PUBLIC_WEB_URL PUBLIC_API_URL WEB_ORIGIN API_ORIGIN

  deployment_validate_port WEB_PORT "$WEB_PORT"
  deployment_validate_port API_PORT "$API_PORT"
}

deployment_validate_port() {
  local name="$1"
  local value="$2"
  if [[ ! "$value" =~ ^[0-9]+$ ]] || (( value < 1 || value > 65535 )); then
    deployment_error "$name must be a port between 1 and 65535."
    return 1
  fi
}

deployment_require_command() {
  local command="$1"
  if ! command -v "$command" >/dev/null 2>&1; then
    deployment_error "required command not found: $command"
    return 1
  fi
}

deployment_export_image_tag() {
  local repository_root="${1:-$DEPLOY_ROOT}"
  local resolver="$repository_root/scripts/deployment/source-version.mjs"
  local resolved_image_tag
  deployment_require_command node
  if [[ ! -f "$resolver" ]]; then
    deployment_error "source version resolver not found: $resolver"
    return 1
  fi
  if ! resolved_image_tag=$(node "$resolver" "$repository_root" image-tag); then
    return 1
  fi
  IMAGE_TAG=$resolved_image_tag
  if [[ ! "$IMAGE_TAG" =~ ^[0-9a-f]{12}$ ]]; then
    deployment_error "IMAGE_TAG must be a 12-character lowercase Git revision."
    return 1
  fi
  export IMAGE_TAG
}

deployment_sync_image_tag() {
  local env_file="$1"
  local image_tag="$2"
  local temporary
  [[ -f "$env_file" ]] || { deployment_error "environment file not found: $env_file"; return 1; }
  [[ "$image_tag" =~ ^[0-9a-f]{12}$ ]] || { deployment_error "IMAGE_TAG must be a 12-character lowercase Git revision."; return 1; }
  temporary=$(mktemp "${env_file}.tmp.XXXXXX") || return 1
  if ! awk -v tag="$image_tag" '
    BEGIN { replaced = 0 }
    /^IMAGE_TAG=/ { print "IMAGE_TAG=" tag; replaced = 1; next }
    { print }
    END { if (!replaced) print "IMAGE_TAG=" tag }
  ' "$env_file" > "$temporary"; then
    rm -f -- "$temporary"
    return 1
  fi
  chmod --reference="$env_file" "$temporary" 2>/dev/null || chmod 600 "$temporary"
  mv -f -- "$temporary" "$env_file"
}

deployment_sync_env_value() {
  local env_file="$1" key="$2" value="$3" temporary
  [[ -f "$env_file" ]] || { deployment_error "environment file not found: $env_file"; return 1; }
  [[ "$key" =~ ^[A-Z][A-Z0-9_]*$ ]] || { deployment_error "invalid environment key: $key"; return 1; }
  temporary=$(mktemp "${env_file}.tmp.XXXXXX") || return 1
  if ! awk -v key="$key" -v value="$value" '
    BEGIN { replaced = 0 }
    $0 ~ ("^" key "=") { print key "=" value; replaced = 1; next }
    { print }
    END { if (!replaced) print key "=" value }
  ' "$env_file" > "$temporary"; then
    rm -f -- "$temporary"; return 1
  fi
  chmod --reference="$env_file" "$temporary" 2>/dev/null || chmod 600 "$temporary"
  mv -f -- "$temporary" "$env_file"
}

deployment_wait_for_compose_health() {
  local health_script="$1"
  local env_file="$2"
  local compose_file="$3"
  local attempts="${DEPLOY_HEALTH_ATTEMPTS:-30}"
  local output
  output=$(mktemp)
  for _ in $(seq 1 "$attempts"); do
    if HEALTH_CHECK_MODE=compose \
      HEALTH_PENDING_DEPLOY=true \
      HEALTH_ENV_FILE="$env_file" \
      HEALTH_COMPOSE_FILE="$compose_file" \
      HEALTH_COMPOSE_ENV_FILE="$env_file" \
      bash "$health_script" --mode compose >"$output" 2>&1; then
      cat "$output"
      rm -f -- "$output"
      return 0
    fi
    sleep 2
  done
  cat "$output" >&2
  rm -f -- "$output"
  return 1
}

deployment_require_server_value() {
  local name="$1"
  local value="${!name:-}"
  if [[ -z "$value" || "$value" == *replace-* ]]; then
    deployment_error "$name must be set to a non-placeholder value in $DEPLOY_ENV_FILE."
    return 1
  fi
}

deployment_require_built_service() {
  local service="$1"
  local artifact routes_manifest expected_api_destination
  case "$service" in
    api) artifact="$DEPLOY_ROOT/apps/api/dist/main.js" ;;
    web) artifact="$DEPLOY_ROOT/apps/web/.next/BUILD_ID" ;;
    *) deployment_error "unknown service: $service"; return 1 ;;
  esac

  if [[ ! -f "$artifact" ]]; then
    deployment_error "$service build output is missing: $artifact"
    deployment_error "run pnpm build from $DEPLOY_ROOT before starting the service."
    return 1
  fi

  if [[ "$service" == "web" ]]; then
    routes_manifest="$DEPLOY_ROOT/apps/web/.next/routes-manifest.json"
    expected_api_destination="${API_ORIGIN%/}/api/:path*"
    if [[ ! -f "$routes_manifest" ]] || ! grep -Fq "$expected_api_destination" "$routes_manifest"; then
      deployment_error "web build does not target API_ORIGIN=$API_ORIGIN."
      deployment_error "load $DEPLOY_ENV_FILE, then run pnpm build before starting Web."
      return 1
    fi
  fi
}

deployment_prepare_runtime_directories() {
  umask 077
  mkdir -p "$DEPLOY_LOG_DIR" "$DEPLOY_PID_DIR"
  chmod 750 "$DEPLOY_LOG_DIR"
  chmod 700 "$DEPLOY_PID_DIR"
}

deployment_pid_file() {
  printf '%s/%s.pid' "$DEPLOY_PID_DIR" "$1"
}

deployment_log_file() {
  printf '%s/%s.log' "$DEPLOY_LOG_DIR" "$1"
}

deployment_listener_pids() {
  local port="$1"
  lsof -nP -tiTCP:"$port" -sTCP:LISTEN 2>/dev/null | sort -u || true
}

deployment_process_cwd() {
  local pid="$1"
  local cwd=""
  if [[ -d "/proc/$pid" ]]; then
    cwd=$(readlink "/proc/$pid/cwd" 2>/dev/null || true)
  fi
  if [[ -z "$cwd" ]]; then
    cwd=$(lsof -a -p "$pid" -d cwd -Fn 2>/dev/null | sed -n 's/^n//p' | head -1)
  fi
  printf '%s' "$cwd"
}

deployment_process_command() {
  ps -p "$1" -o command= 2>/dev/null || true
}

deployment_process_belongs_to_service() {
  local service="$1"
  local pid="$2"
  local cwd command

  [[ "$pid" =~ ^[0-9]+$ ]] || return 1
  kill -0 "$pid" 2>/dev/null || return 1
  cwd=$(deployment_process_cwd "$pid")
  command=$(deployment_process_command "$pid")

  case "$service" in
    api)
      [[ "$cwd" == "$DEPLOY_ROOT/apps/api" ]] && [[ "$command" == *"dist/main.js"* ]]
      ;;
    web)
      [[ "$cwd" == "$DEPLOY_ROOT/apps/web" ]] && [[ "$command" == *"next"* ]]
      ;;
    *)
      return 1
      ;;
  esac
}

deployment_read_managed_pid() {
  local service="$1"
  local pid_file pid
  pid_file=$(deployment_pid_file "$service")
  [[ -f "$pid_file" ]] || return 1
  read -r pid < "$pid_file" || true
  deployment_process_belongs_to_service "$service" "$pid" || return 1
  printf '%s' "$pid"
}

deployment_clean_stale_pid() {
  local service="$1"
  local pid_file
  pid_file=$(deployment_pid_file "$service")
  if [[ -f "$pid_file" ]] && ! deployment_read_managed_pid "$service" >/dev/null; then
    rm -f -- "$pid_file"
  fi
}

deployment_write_pid() {
  local service="$1"
  local pid="$2"
  local pid_file
  pid_file=$(deployment_pid_file "$service")
  printf '%s\n' "$pid" > "$pid_file"
  chmod 600 "$pid_file"
}

deployment_service_port() {
  case "$1" in
    api) printf '%s' "$API_PORT" ;;
    web) printf '%s' "$WEB_PORT" ;;
    *) return 1 ;;
  esac
}

deployment_service_health_url() {
  case "$1" in
    api) printf 'http://127.0.0.1:%s/api/health' "$API_PORT" ;;
    web) printf 'http://127.0.0.1:%s/login' "$WEB_PORT" ;;
    *) return 1 ;;
  esac
}

deployment_http_ok() {
  curl --fail --silent --show-error --max-time 3 --output /dev/null "$1" 2>/dev/null
}

deployment_service_listener_pid() {
  local service="$1"
  local port pids pid count=0 match=""
  port=$(deployment_service_port "$service")
  pids=$(deployment_listener_pids "$port")
  [[ -n "$pids" ]] || return 1

  while IFS= read -r pid; do
    [[ -n "$pid" ]] || continue
    deployment_process_belongs_to_service "$service" "$pid" || return 1
    match="$pid"
    ((count += 1))
  done <<< "$pids"

  (( count == 1 )) || return 1
  printf '%s' "$match"
}

deployment_database_available() {
  command -v pg_isready >/dev/null 2>&1 || return 1
  : "${POSTGRES_HOST:?POSTGRES_HOST is required}"
  : "${POSTGRES_PORT:?POSTGRES_PORT is required}"
  : "${POSTGRES_DB:?POSTGRES_DB is required}"
  : "${POSTGRES_USER:?POSTGRES_USER is required}"
  deployment_validate_port POSTGRES_PORT "$POSTGRES_PORT"
  PGCONNECT_TIMEOUT=3 pg_isready -h "$POSTGRES_HOST" -p "$POSTGRES_PORT" -U "$POSTGRES_USER" -d "$POSTGRES_DB" >/dev/null 2>&1
}

deployment_start_service() {
  local service="$1"
  local port health_url listener_pid existing_pid log_file launcher_pid attempt

  deployment_require_command pnpm
  deployment_require_command lsof
  deployment_require_command curl
  deployment_prepare_runtime_directories
  deployment_clean_stale_pid "$service"
  deployment_require_built_service "$service"

  if [[ "$service" == "api" ]]; then
    deployment_require_server_value DATABASE_URL
    deployment_require_server_value SESSION_SECRET
  fi

  port=$(deployment_service_port "$service")
  health_url=$(deployment_service_health_url "$service")
  log_file=$(deployment_log_file "$service")

  if existing_pid=$(deployment_read_managed_pid "$service"); then
    if [[ "$(deployment_service_listener_pid "$service" 2>/dev/null || true)" == "$existing_pid" ]] && deployment_http_ok "$health_url"; then
      printf '%s already running\nPID: %s\nLog: %s\n' "$(deployment_service_label "$service")" "$existing_pid" "$log_file"
      return 0
    fi
    deployment_error "$service PID $existing_pid is not healthy; stop it before starting a replacement."
    return 1
  fi

  if listener_pid=$(deployment_service_listener_pid "$service" 2>/dev/null); then
    deployment_error "port $port is already used by an unmanaged $service process (PID $listener_pid)."
    deployment_error "create the PID only through this script, then retry."
    return 1
  fi
  if [[ -n "$(deployment_listener_pids "$port")" ]]; then
    deployment_error "port $port is already used by a process outside this project."
    return 1
  fi

  if [[ "$service" == "api" ]]; then
    (
      cd "$DEPLOY_ROOT"
      exec env API_PORT="$API_PORT" WEB_ORIGIN="$WEB_ORIGIN" pnpm --filter @internal-multitable/api start
    ) >> "$log_file" 2>&1 < /dev/null &
  else
    (
      cd "$DEPLOY_ROOT"
      exec env WEB_PORT="$WEB_PORT" API_ORIGIN="$API_ORIGIN" pnpm --filter @internal-multitable/web start
    ) >> "$log_file" 2>&1 < /dev/null &
  fi
  launcher_pid=$!

  for ((attempt = 1; attempt <= DEPLOY_START_TIMEOUT_SECONDS; attempt += 1)); do
    if listener_pid=$(deployment_service_listener_pid "$service" 2>/dev/null) && deployment_http_ok "$health_url"; then
      deployment_write_pid "$service" "$listener_pid"
      printf '%s started\nPID: %s\nLog: %s\n' "$(deployment_service_label "$service")" "$listener_pid" "$log_file"
      return 0
    fi
    if ! kill -0 "$launcher_pid" 2>/dev/null; then
      break
    fi
    sleep 1
  done

  deployment_error "$service did not become healthy. Check $log_file"
  return 1
}

deployment_stop_service() {
  local service="$1"
  local pid pid_file attempt
  deployment_prepare_runtime_directories
  pid_file=$(deployment_pid_file "$service")

  if ! pid=$(deployment_read_managed_pid "$service"); then
    deployment_clean_stale_pid "$service"
    printf '%s already stopped\n' "$(deployment_service_label "$service")"
    return 0
  fi

  if ! kill -TERM "$pid" 2>/dev/null; then
    deployment_error "unable to stop $service PID $pid."
    return 1
  fi
  for ((attempt = 1; attempt <= 20; attempt += 1)); do
    if ! kill -0 "$pid" 2>/dev/null; then
      rm -f -- "$pid_file"
      printf '%s stopped\n' "$(deployment_service_label "$service")"
      return 0
    fi
    sleep 1
  done

  deployment_error "$service PID $pid did not stop after SIGTERM; PID file retained."
  return 1
}

deployment_status_service() {
  local service="$1"
  local pid port health_url listener_pid
  port=$(deployment_service_port "$service")
  health_url=$(deployment_service_health_url "$service")
  if pid=$(deployment_read_managed_pid "$service") && listener_pid=$(deployment_service_listener_pid "$service" 2>/dev/null) && [[ "$listener_pid" == "$pid" ]] && deployment_http_ok "$health_url"; then
    printf 'RUNNING\nPID: %s\nPort: %s\n' "$pid" "$port"
    return 0
  fi
  deployment_clean_stale_pid "$service"
  printf 'STOPPED\nPort: %s\n' "$port"
  return 1
}
