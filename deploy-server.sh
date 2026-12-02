#!/usr/bin/env bash
set -euo pipefail
PROJECT_DIR="${PROJECT_DIR:-/opt/internal-multitable}"
ENV_FILE="${DEPLOY_ENV_FILE:-$PROJECT_DIR/.env.production}"
COMPOSE_FILE="${DEPLOY_COMPOSE_FILE:-$PROJECT_DIR/docker-compose.prod.yml}"
STATE_FILE="${DEPLOY_STATE_FILE:-$PROJECT_DIR/private/deployment-state.json}"
FORCE=false; INITIAL_DATA=false
usage() { echo "Usage: ./deploy-server.sh [--force] [--initial-data]"; }
while (( $# > 0 )); do case "$1" in --force) FORCE=true; shift;; --initial-data) INITIAL_DATA=true; shift;; --help|-h) usage; exit 0;; *) usage >&2; exit 2;; esac; done
cd "$PROJECT_DIR"
# shellcheck source=scripts/deployment/common.sh
source "$PROJECT_DIR/scripts/deployment/common.sh"
[[ -f "$ENV_FILE" ]] || { echo "错误：缺少 $ENV_FILE" >&2; exit 1; }
[[ -f "$COMPOSE_FILE" ]] || { echo "错误：缺少 $COMPOSE_FILE" >&2; exit 1; }
deployment_load_dotenv_file "$ENV_FILE"
deployment_require_dotenv_value "$ENV_FILE" POSTGRES_USER >/dev/null
deployment_require_dotenv_value "$ENV_FILE" POSTGRES_DB >/dev/null
command -v docker >/dev/null 2>&1 || { echo "错误：未找到 Docker" >&2; exit 1; }
command -v node >/dev/null 2>&1 || { echo "错误：未找到 Node.js" >&2; exit 1; }
docker info >/dev/null 2>&1 || { echo "错误：Docker daemon 不可用" >&2; exit 1; }
current_commit=$(git -C "$PROJECT_DIR" rev-parse HEAD 2>/dev/null || true)
source_commit=$(node "$PROJECT_DIR/scripts/deployment/source-version.mjs" "$PROJECT_DIR" commit)
release_tag=$(node "$PROJECT_DIR/scripts/deployment/source-version.mjs" "$PROJECT_DIR" image-tag)
configured_tag=$(deployment_dotenv_value "$ENV_FILE" IMAGE_TAG 2>/dev/null || true)
configured_web_tag=$(deployment_dotenv_value "$ENV_FILE" WEB_IMAGE_TAG 2>/dev/null || true); configured_web_tag=${configured_web_tag:-$configured_tag}
[[ "$configured_tag" =~ ^[0-9a-f]{12}$ ]] || { echo "错误：$ENV_FILE 未设置有效 IMAGE_TAG" >&2; exit 1; }
[[ "$configured_web_tag" =~ ^[0-9a-f]{12}$ ]] || { echo "错误：$ENV_FILE 未设置有效 WEB_IMAGE_TAG" >&2; exit 1; }
compose=(docker compose --env-file "$ENV_FILE" -f "$COMPOSE_FILE")
"${compose[@]}" config --quiet
read_state() { [[ -f "$STATE_FILE" ]] || return 1; node -e 'const fs=require("fs"); const s=JSON.parse(fs.readFileSync(process.argv[1],"utf8")); const w=s.webImageTag||s.imageTag; if(!/^[0-9a-f]{40}$/.test(s.appCommit)||!/^[0-9a-f]{12}$/.test(s.imageTag)||!/^[0-9a-f]{12}$/.test(w)) process.exit(2); process.stdout.write([s.appCommit,s.imageTag,w].join(" "))' "$STATE_FILE"; }
write_state() { local commit="$1" api_tag="$2" web_tag="$3" dir tmp; dir=$(dirname "$STATE_FILE"); mkdir -p "$dir"; umask 077; tmp=$(mktemp "$STATE_FILE.tmp.XXXXXX"); node -e 'const fs=require("fs"); const [f,c,a,w]=process.argv.slice(1); fs.writeFileSync(f,JSON.stringify({appCommit:c,imageTag:a,webImageTag:w,deployedAt:new Date().toISOString()},null,2)+"\n")' "$tmp" "$commit" "$api_tag" "$web_tag"; chmod 600 "$tmp"; mv -f "$tmp" "$STATE_FILE"; }
state_values=$(read_state 2>/dev/null || true); read -r state_commit state_tag state_web_tag <<< "$state_values"
if [[ -z "$state_values" && -n "$current_commit" ]]; then
  running_api=$("${compose[@]}" ps -q api 2>/dev/null || true); running_web=$("${compose[@]}" ps -q web 2>/dev/null || true)
  api_image=$([[ -n "$running_api" ]] && docker inspect --format '{{.Config.Image}}' "$running_api" 2>/dev/null || true); web_image=$([[ -n "$running_web" ]] && docker inspect --format '{{.Config.Image}}' "$running_web" 2>/dev/null || true)
  bootstrap_commit=$(git -C "$PROJECT_DIR" rev-parse --verify "${configured_tag}^{commit}" 2>/dev/null || true)
  if [[ "$configured_web_tag" == "$configured_tag" && "$bootstrap_commit" == "$configured_tag"* && "$api_image" == *":$configured_tag" && "$web_image" == *":$configured_web_tag" ]] && git -C "$PROJECT_DIR" merge-base --is-ancestor "$bootstrap_commit" "$current_commit"; then state_commit=$bootstrap_commit; state_tag=$configured_tag; state_web_tag=$configured_web_tag; write_state "$state_commit" "$state_tag" "$state_web_tag"; echo "Initialized deployment state from verified running images: $state_tag"; elif [[ "$FORCE" != true ]]; then echo "错误：缺少 deployment state，且无法从 Git 历史、IMAGE_TAG 与运行镜像安全 bootstrap；请使用 --force" >&2; exit 1; fi
fi
if [[ -n "$current_commit" && -n "$state_commit" ]]; then
  git -C "$PROJECT_DIR" cat-file -e "${state_commit}^{commit}" 2>/dev/null || { echo "错误：deployment state appCommit 不在当前 Git 历史中" >&2; exit 1; }
  git -C "$PROJECT_DIR" merge-base --is-ancestor "$state_commit" "$current_commit" || { echo "错误：deployment state appCommit 不是当前 HEAD 的祖先" >&2; exit 1; }
  if [[ "$FORCE" != true && ( "$configured_tag" != "$state_tag" || "$configured_web_tag" != "$state_web_tag" ) ]]; then echo "错误：.env.production 镜像标签与 deployment state 不一致" >&2; exit 1; fi
fi
changed=(); if [[ -n "$current_commit" && -n "$state_commit" && "$state_commit" != "$current_commit" ]]; then
  while IFS= read -r file; do [[ -n "$file" ]] && changed+=("$file"); done < <(git -C "$PROJECT_DIR" diff --name-only "$state_commit" "$current_commit")
fi
deployment_reset_plan
if [[ "$FORCE" == true || -z "$current_commit" ]]; then web=true; api=true; migrate=true; bootstrap=true; storage=true; seed=true; else
  for file in "${changed[@]}"; do deployment_classify_changed_file "$file"; done
fi
[[ "$INITIAL_DATA" == true ]] && seed=true
echo "Current Git HEAD: ${current_commit:-release package}"; echo "Last deployed app commit: ${state_commit:-none}"; if ((${#changed[@]})); then printf 'Changed files:\n'; printf '  %s\n' "${changed[@]}"; fi
echo "Deployment plan:"; echo "- web: $([[ "$web" == true ]] && echo 'BUILD + RECREATE' || echo SKIP)"; echo "- api: $([[ "$api" == true ]] && echo 'BUILD + RECREATE' || echo SKIP)"; echo "- migrate: $([[ "$migrate" == true ]] && echo RUN || echo SKIP)"; echo "- seed: $([[ "$seed" == true ]] && echo RUN || echo SKIP)"; echo "- bootstrap: $([[ "$bootstrap" == true ]] && echo RUN || echo SKIP)"
if [[ "$web" != true && "$api" != true && "$migrate" != true && "$seed" != true && "$bootstrap" != true ]]; then echo "No application build inputs changed."; echo "No application deployment required."; echo "PASS"; exit 0; fi
old_env_tag=$configured_tag; old_web_tag=$configured_web_tag; env_changed=false
restore_env() {
  if [[ "$env_changed" == true ]]; then
    deployment_sync_image_tag "$ENV_FILE" "$old_env_tag" || true
    deployment_sync_env_value "$ENV_FILE" WEB_IMAGE_TAG "$old_web_tag" || true
    export IMAGE_TAG="$old_env_tag"
    export WEB_IMAGE_TAG="$old_web_tag"
    rollback_services=(); [[ "$api" == true ]] && rollback_services+=(api); [[ "$web" == true ]] && rollback_services+=(web)
    ((${#rollback_services[@]})) && "${compose[@]}" up -d --no-deps "${rollback_services[@]}" >/dev/null 2>&1 || true
  fi
}
trap restore_env ERR
candidate_tag=${current_commit:0:12}; [[ "$candidate_tag" =~ ^[0-9a-f]{12}$ ]] || candidate_tag=$release_tag
if [[ "$api" == true && "$candidate_tag" != "$configured_tag" ]]; then deployment_sync_image_tag "$ENV_FILE" "$candidate_tag"; export IMAGE_TAG="$candidate_tag"; env_changed=true; configured_tag=$candidate_tag; fi
if [[ "$web" == true && "$candidate_tag" != "$configured_web_tag" ]]; then deployment_sync_env_value "$ENV_FILE" WEB_IMAGE_TAG "$candidate_tag"; export WEB_IMAGE_TAG="$candidate_tag"; env_changed=true; configured_web_tag=$candidate_tag; fi
"${compose[@]}" rm -f migrate seed storage-init business-bootstrap initial-data >/dev/null 2>&1 || true
build_services=(); [[ "$api" == true ]] && build_services+=(api); [[ "$migrate" == true ]] && build_services+=(migrate); [[ "$web" == true ]] && build_services+=(web); [[ "$storage" == true ]] && build_services+=(storage-init); ((${#build_services[@]})) && "${compose[@]}" build "${build_services[@]}"
"${compose[@]}" up -d postgres
for attempt in $(seq 1 24); do if "${compose[@]}" exec -T postgres pg_isready -U "${POSTGRES_USER:?POSTGRES_USER is required}" -d "${POSTGRES_DB:?POSTGRES_DB is required}" >/dev/null 2>&1; then break; fi; [[ "$attempt" == 24 ]] && { echo "错误：PostgreSQL 未就绪" >&2; exit 1; }; sleep 5; done
[[ "$migrate" == true ]] && "${compose[@]}" run --rm --no-deps migrate; [[ "$seed" == true ]] && "${compose[@]}" run --rm --no-deps seed; [[ "$storage" == true ]] && "${compose[@]}" run --rm --no-deps storage-init; [[ "$bootstrap" == true ]] && "${compose[@]}" run --rm --no-deps business-bootstrap; [[ "$INITIAL_DATA" == true ]] && "${compose[@]}" run --rm --no-deps initial-data
services=(); [[ "$api" == true ]] && services+=(api); [[ "$web" == true ]] && services+=(web); ((${#services[@]})) && "${compose[@]}" up -d --no-deps "${services[@]}"
if [[ -z $("${compose[@]}" ps -q nginx 2>/dev/null || true) ]]; then "${compose[@]}" up -d --no-deps nginx; fi
deployment_wait_for_compose_health "$PROJECT_DIR/scripts/health-check.sh" "$ENV_FILE" "$COMPOSE_FILE"
write_state "${current_commit:-$source_commit}" "$configured_tag" "$configured_web_tag"
trap - ERR; echo "PASS"
