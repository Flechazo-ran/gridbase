#!/usr/bin/env bash
set -euo pipefail

SCRIPT_ROOT=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)
# shellcheck source=scripts/local/common.sh
source "$SCRIPT_ROOT/scripts/local/common.sh"
cd "$LOCAL_ROOT"

force=0
if (( $# == 1 )) && [[ "$1" == "--force" ]]; then
  force=1
elif (( $# > 0 )); then
  echo "用法：./stop-local.sh [--force]" >&2
  exit 2
fi

if [[ ! -f "$LOCAL_ENV_FILE" ]]; then
  echo "错误：缺少 $LOCAL_ENV_FILE，无法安全定位本地 Compose 项目。" >&2
  exit 1
fi
for command in docker lsof ps; do
  if ! command -v "$command" >/dev/null 2>&1; then
    echo "错误：未找到 $command，无法安全停止本地服务。" >&2
    exit 1
  fi
done

web_port=$(local_env_value WEB_PORT 3100)
api_port=$(local_env_value API_PORT 3101)
local_validate_port WEB_PORT "$web_port"
local_validate_port API_PORT "$api_port"
mkdir -p -- "$LOCAL_RUN_DIR"
chmod 700 "$LOCAL_RUN_DIR"

stop_service() {
  local service="$1"
  local port="$2"
  local pid_file signal label remaining pid
  pid_file=$(local_pid_file "$service")
  signal=TERM
  label="正常停止"
  if (( force == 1 )); then signal=KILL; label="强制停止"; fi

  if ! local_read_managed_pid "$service" >/dev/null; then
    if pid=$(local_adopt_service_pid_from_port "$service" "$port"); then
      echo "$service: 已从经过校验的项目进程组恢复 PID ${pid}。"
    fi
  fi

  if pid=$(local_read_managed_pid "$service"); then
    echo "$service: 正在${label}项目进程 PID $pid..."
    local_signal_managed_service "$service" "$signal" || true
  else
    if [[ -f "$pid_file" ]]; then
      echo "$service: 检测到失效 PID 文件，已清理。"
      rm -f -- "$pid_file"
    fi
    if local_port_owner_state "$service" "$port"; then
      remaining=$(local_listener_pids "$port")
      echo "$service: 发现当前项目启动但未受 PID 文件管理的监听进程：$remaining" >&2
      echo "为避免误杀，未自动终止；请保留现场并检查进程命令。" >&2
      return 1
    else
      state=$?
      if (( state == 2 )); then
        echo "$service: 端口 $port 被其他程序占用，未执行终止操作。" >&2
        return 1
      fi
      echo "$service: 已停止。"
      return 0
    fi
  fi

  for _ in {1..20}; do
    if [[ -z "$(local_listener_pids "$port")" ]]; then
      rm -f -- "$pid_file"
      echo "$service: 已停止。"
      return 0
    fi
    sleep 0.5
  done

  if (( force == 0 )); then
    echo "$service: 未能在 10 秒内正常停止，请运行 ./stop-local.sh --force。" >&2
  else
    echo "$service: 强制终止后端口仍被占用；为避免误杀其他程序，已停止继续操作。" >&2
  fi
  return 1
}

stop_error=0
stop_service web "$web_port" || stop_error=1
stop_service api "$api_port" || stop_error=1

postgres_status="已停止"
if docker info >/dev/null 2>&1; then
  docker compose --env-file "$LOCAL_ENV_FILE" -f "$LOCAL_COMPOSE_FILE" down >/dev/null
  if [[ -n "$(local_postgres_container_id)" ]]; then
    postgres_status="停止失败"
    stop_error=1
  fi
else
  postgres_status="Docker daemon 未运行（容器不会处于运行状态）"
fi

if (( stop_error != 0 )); then
  echo "停止操作未完全完成；未删除任何数据库或附件数据。" >&2
  exit 1
fi

cat <<EOF

========================================
internal-multitable 已停止
========================================

Web: 已停止
API: 已停止
PostgreSQL: $postgres_status

数据库数据：已保留
附件数据：已保留
Docker volume：未删除

重新启动:
./start-local.sh
========================================
EOF
