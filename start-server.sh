#!/usr/bin/env bash
set -euo pipefail

PROJECT_DIR="${PROJECT_DIR:-/opt/internal-multitable}"
ENV_FILE="$PROJECT_DIR/.env.production"
COMPOSE_FILE="$PROJECT_DIR/docker-compose.prod.yml"
STATE_FILE="${DEPLOY_STATE_FILE:-$PROJECT_DIR/private/deployment-state.json}"
# shellcheck source=scripts/deployment/common.sh
source "$PROJECT_DIR/scripts/deployment/common.sh"

cd "$PROJECT_DIR"

if [ ! -f "$ENV_FILE" ]; then
  echo "错误：缺少 $ENV_FILE"
  exit 1
fi

if [ ! -f "$COMPOSE_FILE" ]; then
  echo "错误：缺少 $COMPOSE_FILE"
  exit 1
fi

deployment_load_dotenv_file "$ENV_FILE"
configured_tag=$(deployment_dotenv_value "$ENV_FILE" IMAGE_TAG 2>/dev/null || true)
configured_web_tag=$(deployment_dotenv_value "$ENV_FILE" WEB_IMAGE_TAG 2>/dev/null || true)
configured_web_tag=${configured_web_tag:-$configured_tag}

if [ -z "$configured_tag" ]; then
  echo "错误：$ENV_FILE 未设置 IMAGE_TAG"
  exit 1
fi

if [[ ! "$configured_tag" =~ ^[0-9a-f]{12}$ ]]; then
  echo "错误：.env.production 的 IMAGE_TAG 无效"
  exit 1
fi
release_tag="$configured_tag"
if [[ -f "$STATE_FILE" ]]; then
  state_tags=$(node -e 'const fs=require("fs");const s=JSON.parse(fs.readFileSync(process.argv[1],"utf8"));process.stdout.write((s.imageTag||"")+" "+(s.webImageTag||s.imageTag||""))' "$STATE_FILE" 2>/dev/null || true)
  [[ "$state_tags" == "$configured_tag $configured_web_tag" ]] || { echo "错误：应用镜像标签与 deployment state 不一致"; exit 1; }
fi

echo "========== 日常启动 internal-multitable =========="
echo "Release IMAGE_TAG: $release_tag"
echo "只启动 postgres/api/web/nginx；不会 build、migration、seed 或 bootstrap。"

docker compose \
  --env-file "$ENV_FILE" \
  -f "$COMPOSE_FILE" \
  start postgres api web nginx

echo
echo "========== 当前服务状态 =========="

docker compose \
  --env-file "$ENV_FILE" \
  -f "$COMPOSE_FILE" \
  ps -a

echo
echo "========== 启动命令执行完成 =========="

deployment_wait_for_compose_health "$PROJECT_DIR/scripts/health-check.sh" "$ENV_FILE" "$COMPOSE_FILE"
