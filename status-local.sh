#!/usr/bin/env bash
set -euo pipefail

SCRIPT_ROOT=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)
# shellcheck source=scripts/local/common.sh
source "$SCRIPT_ROOT/scripts/local/common.sh"
cd "$LOCAL_ROOT"

if (( $# > 0 )); then
  echo "用法：./status-local.sh" >&2
  exit 2
fi
if [[ ! -f "$LOCAL_ENV_FILE" ]]; then
  echo "错误：缺少 $LOCAL_ENV_FILE。" >&2
  exit 1
fi

web_port=$(local_env_value WEB_PORT 3100)
api_port=$(local_env_value API_PORT 3101)
local_validate_port WEB_PORT "$web_port"
local_validate_port API_PORT "$api_port"

service_status() {
  local service="$1"
  local port="$2"
  local url="$3"
  local pid_file
  pid_file=$(local_pid_file "$service")

  if [[ -f "$pid_file" ]] && ! local_read_managed_pid "$service" >/dev/null; then
    echo "STALE_PID"
    return
  fi
  if local_http_ok "$url"; then
    if local_port_owner_state "$service" "$port"; then
      echo "RUNNING"
    else
      echo "RUNNING_UNKNOWN_OWNER"
    fi
    return
  fi
  if [[ -n "$(local_listener_pids "$port")" ]]; then
    if local_port_owner_state "$service" "$port"; then
      echo "STARTING_OR_UNHEALTHY"
    else
      echo "PORT_OCCUPIED_BY_OTHER"
    fi
    return
  fi
  echo "STOPPED"
}

web_status=$(service_status web "$web_port" "http://127.0.0.1:$web_port/login")
api_status=$(service_status api "$api_port" "http://127.0.0.1:$api_port/api/health")
postgres_status="STOPPED"
if command -v docker >/dev/null 2>&1 && docker info >/dev/null 2>&1; then
  if local_postgres_state; then
    postgres_status="RUNNING"
  elif [[ -n "$(local_postgres_container_id)" ]]; then
    postgres_status="STARTING_OR_UNHEALTHY"
  fi
else
  postgres_status="DOCKER_UNAVAILABLE"
fi

cat <<EOF
========================================
internal-multitable 本地运行状态
========================================

Web        $web_status
API        $api_status
PostgreSQL $postgres_status

Web URL: http://localhost:$web_port
API URL: http://localhost:$api_port

Web 日志: private/logs/local/web.log
API 日志: private/logs/local/api.log
========================================
EOF
