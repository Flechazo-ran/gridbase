#!/usr/bin/env bash
set -euo pipefail

SCRIPT_ROOT=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)
# shellcheck source=scripts/local/common.sh
source "$SCRIPT_ROOT/scripts/local/common.sh"
cd "$LOCAL_ROOT"

if (( $# > 0 )); then
  echo "用法：./start-local.sh" >&2
  exit 2
fi

for command in docker node pnpm curl lsof ps awk; do
  if ! command -v "$command" >/dev/null 2>&1; then
    echo "错误：未找到 $command，请先安装项目所需工具。" >&2
    exit 1
  fi
done

if ! docker compose version >/dev/null 2>&1; then
  echo "错误：当前 Docker 未提供 Compose v2，请安装或更新 Docker Desktop。" >&2
  exit 1
fi
if ! docker info >/dev/null 2>&1; then
  echo "错误：Docker daemon 未运行，请先启动 Docker Desktop。" >&2
  exit 1
fi
if [[ ! -f "$LOCAL_ENV_FILE" ]]; then
  echo "错误：缺少 $LOCAL_ENV_FILE。请从 .env.example 创建并填写本地配置。" >&2
  exit 1
fi
if [[ ! -d "$LOCAL_ROOT/node_modules/.pnpm" ]]; then
  echo "错误：项目依赖尚未安装，请先在项目根目录运行 pnpm install。" >&2
  exit 1
fi

node_major=$(node -p 'Number(process.versions.node.split(".")[0])')
pnpm_major=$(pnpm --version | awk -F. '{print $1}')
if (( node_major < 22 )); then
  echo "错误：当前 Node.js 版本过低，本项目要求 Node.js 22 或更高版本。" >&2
  exit 1
fi
if [[ ! "$pnpm_major" =~ ^[0-9]+$ ]] || (( pnpm_major < 10 )); then
  echo "错误：当前 pnpm 版本过低，本项目要求 pnpm 10 或更高版本。" >&2
  exit 1
fi

for key in POSTGRES_DB POSTGRES_USER POSTGRES_PASSWORD DATABASE_URL SESSION_SECRET; do
  local_require_env "$key"
done

web_port=$(local_env_value WEB_PORT 3100)
api_port=$(local_env_value API_PORT 3101)
postgres_port=$(local_env_value POSTGRES_PORT 5432)
web_origin=$(local_env_value WEB_ORIGIN "http://localhost:$web_port")
api_origin=$(local_env_value API_ORIGIN "http://localhost:$api_port")
local_validate_port WEB_PORT "$web_port"
local_validate_port API_PORT "$api_port"
local_validate_port POSTGRES_PORT "$postgres_port"
if [[ "$web_port" == "$api_port" ]]; then
  echo "错误：WEB_PORT 与 API_PORT 不能相同。" >&2
  exit 1
fi

mkdir -p -- "$LOCAL_RUN_DIR" "$LOCAL_LOG_DIR"
chmod 700 "$LOCAL_RUN_DIR" "$LOCAL_LOG_DIR"
lock_dir="$LOCAL_RUN_DIR/start.lock"
if ! mkdir "$lock_dir" 2>/dev/null; then
  echo "错误：另一个本地启动操作正在进行，请稍后重试。" >&2
  exit 1
fi
trap 'rmdir "$lock_dir" 2>/dev/null || true' EXIT

local_clean_stale_pid web >/dev/null || true
local_clean_stale_pid api >/dev/null || true

local_adopt_service_pid_from_port web "$web_port" >/dev/null 2>&1 || true
local_adopt_service_pid_from_port api "$api_port" >/dev/null 2>&1 || true

web_existing=0
api_existing=0
for entry in "web:$web_port" "api:$api_port"; do
  service=${entry%%:*}
  port=${entry##*:}
  if local_port_owner_state "$service" "$port"; then
    if [[ "$service" == "web" ]]; then web_existing=1; else api_existing=1; fi
  else
    state=$?
    if (( state == 2 )); then
      echo "错误：端口 $port 已被其他程序占用，未执行任何终止操作。" >&2
      echo "请运行 lsof -nP -iTCP:$port -sTCP:LISTEN 查看占用者。" >&2
      exit 1
    fi
  fi
done

postgres_container=$(local_postgres_container_id)
if [[ -z "$postgres_container" ]]; then
  postgres_pids=$(local_listener_pids "$postgres_port")
  if [[ -n "$postgres_pids" ]]; then
    echo "错误：PostgreSQL 端口 $postgres_port 已被当前项目 Compose 之外的程序占用。" >&2
    echo "脚本不会终止未知进程，请先安全处理端口冲突。" >&2
    exit 1
  fi
fi

echo "正在启动 PostgreSQL..."
docker compose --env-file "$LOCAL_ENV_FILE" -f "$LOCAL_COMPOSE_FILE" up -d postgres >/dev/null
if ! local_wait_for_postgres 60; then
  echo "错误：PostgreSQL 未在 60 秒内进入 healthy 状态。" >&2
  docker compose --env-file "$LOCAL_ENV_FILE" -f "$LOCAL_COMPOSE_FILE" ps >&2 || true
  exit 1
fi

echo "正在对齐数据库 Migration..."
if ! CI=true pnpm db:deploy; then
  echo "错误：数据库 Migration 执行失败，已停止本地 API/Web 启动。" >&2
  exit 1
fi

started_web=0
started_api=0
cleanup_failed_start() {
  if (( started_web == 1 )); then local_signal_managed_service web TERM || true; fi
  if (( started_api == 1 )); then local_signal_managed_service api TERM || true; fi
}
trap 'status=$?; if (( status != 0 )); then cleanup_failed_start; fi; rmdir "$lock_dir" 2>/dev/null || true; exit "$status"' EXIT

start_service() {
  local service="$1"
  local pid_file log_file pid
  pid_file=$(local_pid_file "$service")
  log_file=$(local_log_file "$service")
  printf '\n===== %s local start: %s =====\n' "$service" "$(date '+%Y-%m-%d %H:%M:%S')" >> "$log_file"
  chmod 600 "$log_file"
  if [[ "$service" == "web" ]]; then
    pid=$(WEB_PORT="$web_port" API_ORIGIN="$api_origin" node "$LOCAL_ROOT/scripts/local/spawn-service.mjs" web "$LOCAL_ROOT" "$log_file")
  else
    pid=$(API_PORT="$api_port" WEB_ORIGIN="$web_origin" node "$LOCAL_ROOT/scripts/local/spawn-service.mjs" api "$LOCAL_ROOT" "$log_file")
  fi
  [[ "$pid" =~ ^[0-9]+$ ]] || { echo "错误：无法取得 $service 后台进程 PID。" >&2; return 1; }
  printf '%s\n' "$pid" > "$pid_file"
  chmod 600 "$pid_file"
}

if (( api_existing == 0 )); then
  echo "正在后台启动 API..."
  start_service api
  started_api=1
else
  echo "API 已由当前项目运行，跳过重复启动。"
fi
if (( web_existing == 0 )); then
  echo "正在后台启动 Web..."
  start_service web
  started_web=1
else
  echo "Web 已由当前项目运行，跳过重复启动。"
fi

if ! local_wait_for_url "http://127.0.0.1:$api_port/api/health" 60; then
  echo "错误：API 启动超时，请查看 $(local_log_file api)。" >&2
  exit 1
fi
if ! local_wait_for_url "http://127.0.0.1:$web_port/login" 60; then
  echo "错误：Web 启动超时，请查看 $(local_log_file web)。" >&2
  exit 1
fi

trap 'rmdir "$lock_dir" 2>/dev/null || true' EXIT

if (( web_existing == 1 && api_existing == 1 )); then
  heading="internal-multitable 已经运行"
else
  heading="internal-multitable 启动成功"
fi

cat <<EOF

========================================
$heading
========================================

Web:
http://localhost:$web_port

API:
http://localhost:$api_port

数据库:
Docker PostgreSQL 已运行

停止系统:
./stop-local.sh

查看状态:
./status-local.sh

日志目录:
private/logs/local/

========================================
EOF
