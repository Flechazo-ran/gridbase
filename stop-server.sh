#!/usr/bin/env bash
set -euo pipefail

PROJECT_DIR="${PROJECT_DIR:-/opt/internal-multitable}"
ENV_FILE="$PROJECT_DIR/.env.production"
COMPOSE_FILE="$PROJECT_DIR/docker-compose.prod.yml"

cd "$PROJECT_DIR"

if [ ! -f "$ENV_FILE" ]; then
  echo "错误：缺少 $ENV_FILE"
  exit 1
fi

if [ ! -f "$COMPOSE_FILE" ]; then
  echo "错误：缺少 $COMPOSE_FILE"
  exit 1
fi

echo "========== 停止 internal-multitable =========="
echo "仅停止 Compose 服务；不会删除容器、数据库 Volume 或附件 Volume。"

docker compose \
  --env-file "$ENV_FILE" \
  -f "$COMPOSE_FILE" \
  stop

echo
echo "========== 当前服务状态 =========="

docker compose \
  --env-file "$ENV_FILE" \
  -f "$COMPOSE_FILE" \
  ps -a

echo
echo "========== 系统已停止 =========="
echo "数据库 Volume、附件 Volume、容器及数据均未删除。"
