#!/usr/bin/env bash

LOCAL_ROOT=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd -P)
LOCAL_ENV_FILE="$LOCAL_ROOT/.env"
LOCAL_RUN_DIR="$LOCAL_ROOT/private/run/local"
LOCAL_LOG_DIR="$LOCAL_ROOT/private/logs/local"
LOCAL_COMPOSE_FILE="$LOCAL_ROOT/docker-compose.dev.yml"

local_env_value() {
  local key="$1"
  local fallback="${2:-}"
  local value

  value=$(awk -v key="$key" '
    /^[[:space:]]*#/ { next }
    {
      line = $0
      sub(/^[[:space:]]*/, "", line)
      if (index(line, key "=") == 1) {
        sub("^" key "=", "", line)
        sub(/\r$/, "", line)
        print line
        exit
      }
    }
  ' "$LOCAL_ENV_FILE")

  if [[ -z "$value" ]]; then
    printf '%s' "$fallback"
    return
  fi
  if [[ "$value" == \"*\" && "$value" == *\" ]]; then
    value=${value:1:${#value}-2}
  elif [[ "$value" == \'*\' && "$value" == *\' ]]; then
    value=${value:1:${#value}-2}
  fi
  printf '%s' "$value"
}

local_require_env() {
  local key="$1"
  if [[ -z "$(local_env_value "$key")" ]]; then
    echo "错误：.env 中缺少必填变量 $key。请参考 .env.example 补齐后重试。" >&2
    return 1
  fi
}

local_validate_port() {
  local name="$1"
  local value="$2"
  if [[ ! "$value" =~ ^[0-9]+$ ]] || (( value < 1 || value > 65535 )); then
    echo "错误：.env 中的 $name 必须是 1-65535 之间的端口号。" >&2
    return 1
  fi
}

local_pid_file() {
  printf '%s/%s.pid' "$LOCAL_RUN_DIR" "$1"
}

local_log_file() {
  printf '%s/%s.log' "$LOCAL_LOG_DIR" "$1"
}

local_listener_pids() {
  local port="$1"
  lsof -nP -tiTCP:"$port" -sTCP:LISTEN 2>/dev/null | sort -u || true
}

local_process_cwd() {
  local pid="$1"
  lsof -a -p "$pid" -d cwd -Fn 2>/dev/null | sed -n 's/^n//p' | head -1
}

local_process_command() {
  local pid="$1"
  ps -p "$pid" -o command= 2>/dev/null || true
}

local_process_belongs_to_service() {
  local service="$1"
  local pid="$2"
  local cwd command

  [[ "$pid" =~ ^[0-9]+$ ]] || return 1
  kill -0 "$pid" 2>/dev/null || return 1
  cwd=$(local_process_cwd "$pid")
  command=$(local_process_command "$pid")
  [[ "$cwd" == "$LOCAL_ROOT" || "$cwd" == "$LOCAL_ROOT/"* ]] || return 1

  case "$service" in
    web)
      [[ "$command" == *"dev:web"* || "$command" == *"next dev"* || "$command" == *"next-server"* || "$command" == *"apps/web"* ]]
      ;;
    api)
      [[ "$command" == *"dev:api"* || "$command" == *"nest start"* || "$command" == *"apps/api"* ]]
      ;;
    *)
      return 1
      ;;
  esac
}

local_read_managed_pid() {
  local service="$1"
  local pid_file pid
  pid_file=$(local_pid_file "$service")
  [[ -f "$pid_file" ]] || return 1
  read -r pid < "$pid_file" || true
  if local_process_belongs_to_service "$service" "$pid"; then
    printf '%s' "$pid"
    return 0
  fi
  return 1
}

local_clean_stale_pid() {
  local service="$1"
  local pid_file
  pid_file=$(local_pid_file "$service")
  if [[ -f "$pid_file" ]] && ! local_read_managed_pid "$service" >/dev/null; then
    rm -f -- "$pid_file"
    return 0
  fi
  return 1
}

local_port_owner_state() {
  local service="$1"
  local port="$2"
  local pids pid found=0
  pids=$(local_listener_pids "$port")
  [[ -n "$pids" ]] || return 1
  while IFS= read -r pid; do
    [[ -n "$pid" ]] || continue
    if ! local_process_belongs_to_service "$service" "$pid"; then
      return 2
    fi
    found=1
  done <<< "$pids"
  (( found == 1 ))
}

local_find_service_group_leader_from_port() {
  local service="$1"
  local port="$2"
  local pids pid pgid common_pgid=""
  pids=$(local_listener_pids "$port")
  [[ -n "$pids" ]] || return 1
  while IFS= read -r pid; do
    [[ -n "$pid" ]] || continue
    local_process_belongs_to_service "$service" "$pid" || return 1
    pgid=$(local_service_pgid "$pid")
    [[ "$pgid" =~ ^[0-9]+$ ]] || return 1
    if [[ -z "$common_pgid" ]]; then
      common_pgid="$pgid"
    elif [[ "$common_pgid" != "$pgid" ]]; then
      return 1
    fi
  done <<< "$pids"
  [[ -n "$common_pgid" ]] || return 1
  local_process_belongs_to_service "$service" "$common_pgid" || return 1
  printf '%s' "$common_pgid"
}

local_adopt_service_pid_from_port() {
  local service="$1"
  local port="$2"
  local pid pid_file
  pid=$(local_find_service_group_leader_from_port "$service" "$port") || return 1
  pid_file=$(local_pid_file "$service")
  printf '%s\n' "$pid" > "$pid_file"
  chmod 600 "$pid_file"
  printf '%s' "$pid"
}

local_http_ok() {
  local url="$1"
  curl --fail --silent --show-error --max-time 3 --output /dev/null "$url" 2>/dev/null
}

local_postgres_container_id() {
  docker compose --env-file "$LOCAL_ENV_FILE" -f "$LOCAL_COMPOSE_FILE" ps -q postgres 2>/dev/null || true
}

local_postgres_state() {
  local container_id state health
  container_id=$(local_postgres_container_id)
  [[ -n "$container_id" ]] || return 1
  state=$(docker inspect --format '{{.State.Status}}' "$container_id" 2>/dev/null || true)
  health=$(docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}' "$container_id" 2>/dev/null || true)
  [[ "$state" == "running" && "$health" == "healthy" ]]
}

local_wait_for_url() {
  local url="$1"
  local attempts="${2:-60}"
  local index
  for (( index=1; index<=attempts; index++ )); do
    if local_http_ok "$url"; then
      return 0
    fi
    sleep 1
  done
  return 1
}

local_wait_for_postgres() {
  local attempts="${1:-60}"
  local index
  for (( index=1; index<=attempts; index++ )); do
    if local_postgres_state; then
      return 0
    fi
    sleep 1
  done
  return 1
}

local_service_pgid() {
  local pid="$1"
  ps -p "$pid" -o pgid= 2>/dev/null | tr -d '[:space:]'
}

local_signal_managed_service() {
  local service="$1"
  local signal="$2"
  local pid pgid
  pid=$(local_read_managed_pid "$service") || return 1
  pgid=$(local_service_pgid "$pid")
  if [[ "$pgid" == "$pid" ]]; then
    kill -"$signal" -- "-$pgid" 2>/dev/null || true
  else
    kill -"$signal" "$pid" 2>/dev/null || true
  fi
  return 0
}
