#!/usr/bin/env bash
set -euo pipefail

ROOT=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd -P)
REMOTE=${DEPLOY_REMOTE:-origin}
BRANCH=${DEPLOY_BRANCH:-main}
ENV_FILE=${DEPLOY_ENV_FILE:-"$ROOT/.env.production"}
COMPOSE_FILE=${DEPLOY_COMPOSE_FILE:-"$ROOT/docker-compose.prod.yml"}
STATE_DIR=${DEPLOY_STATE_DIR:-"$ROOT/.deployment"}
STATE_FILE=${DEPLOY_STATE_FILE:-"$STATE_DIR/update-production.last-success"}
CHECK_ONLY=false

usage() {
  cat <<'EOF'
Usage: scripts/deployment/update-production.sh [--check]

Environment overrides:
  DEPLOY_REMOTE        Git remote name (default: origin)
  DEPLOY_BRANCH        Deployment branch (default: main)
  DEPLOY_ENV_FILE      Production Compose environment file
  DEPLOY_COMPOSE_FILE  Production Compose file
  DEPLOY_COMMIT        Optional commit reachable from DEPLOY_BRANCH
  DEPLOY_STATE_DIR     Ignored local deployment-state directory
  UPDATE_BACKUP_ROOT   Backup root (default: private/backups/updates)

The update path intentionally refuses dirty or non-fast-forward Git states and
never runs git reset, docker compose down -v, docker volume rm, or prisma
migrate reset.
EOF
}

if [[ "${1:-}" == "--check" ]]; then
  CHECK_ONLY=true
  shift
elif [[ "${1:-}" == "--help" || "${1:-}" == "-h" ]]; then
  usage
  exit 0
fi
if (( $# > 0 )); then
  usage >&2
  exit 2
fi

fail() {
  printf 'UPDATE FAIL: %s\n' "$*" >&2
  exit 1
}

require_command() {
  command -v "$1" >/dev/null 2>&1 || fail "required command not found: $1"
}

require_clean_worktree() {
  git -C "$ROOT" diff --quiet || fail "tracked working tree changes must be committed before update"
  git -C "$ROOT" diff --cached --quiet || fail "staged changes must be committed before update"
  [[ -z "$(git -C "$ROOT" ls-files -o --exclude-standard)" ]] || fail "untracked non-ignored files must be resolved before update"
}

require_command git
require_command docker
[[ -f "$ENV_FILE" ]] || fail "production environment file not found: $ENV_FILE"
[[ -f "$COMPOSE_FILE" ]] || fail "production Compose file not found: $COMPOSE_FILE"
git -C "$ROOT" check-ref-format --branch "$BRANCH" >/dev/null || fail "invalid deployment branch: $BRANCH"

# shellcheck source=scripts/deployment/common.sh
source "$ROOT/scripts/deployment/common.sh"
deployment_load_dotenv_file "$ENV_FILE"
deployment_export_image_tag "$ROOT"
compose=(docker compose --env-file "$ENV_FILE" -f "$COMPOSE_FILE")
"${compose[@]}" config --quiet || fail "production Compose configuration is invalid"

if [[ "$CHECK_ONLY" == true ]]; then
  bash -n "$0"
  printf 'UPDATE CHECK PASS\n'
  exit 0
fi

require_clean_worktree
current_branch=$(git -C "$ROOT" branch --show-current)
[[ "$current_branch" == "$BRANCH" ]] || fail "checked-out branch is $current_branch; expected $BRANCH"
before_commit=$(git -C "$ROOT" rev-parse HEAD)
printf 'Current commit: %s\n' "$before_commit"

git -C "$ROOT" fetch --prune "$REMOTE" "$BRANCH"
remote_ref="refs/remotes/$REMOTE/$BRANCH"
git -C "$ROOT" show-ref --verify --quiet "$remote_ref" || fail "remote branch was not fetched: $REMOTE/$BRANCH"

if [[ -n "${DEPLOY_COMMIT:-}" ]]; then
  target_commit=$(git -C "$ROOT" rev-parse --verify "${DEPLOY_COMMIT}^{commit}") || fail "DEPLOY_COMMIT is not a commit"
  git -C "$ROOT" merge-base --is-ancestor "$target_commit" "$remote_ref" || fail "DEPLOY_COMMIT is not reachable from $REMOTE/$BRANCH"
else
  target_commit=$(git -C "$ROOT" rev-parse "$remote_ref^{commit}")
fi

git -C "$ROOT" merge-base --is-ancestor "$before_commit" "$target_commit" || fail "update is not fast-forward; resolve Git history manually"
if [[ "$before_commit" == "$target_commit" ]]; then
  printf 'UPDATE PASS %s (already current)\n' "$target_commit"
  exit 0
fi

backup_root=${UPDATE_BACKUP_ROOT:-"$ROOT/private/backups/updates"}
printf 'Creating pre-update backup in %s\n' "$backup_root"
BACKUP_MODE=compose \
BACKUP_ENV_FILE="$ENV_FILE" \
BACKUP_COMPOSE_FILE="$COMPOSE_FILE" \
BACKUP_COMPOSE_ENV_FILE="$ENV_FILE" \
BACKUP_ROOT="$backup_root" \
bash "$ROOT/scripts/backup.sh"

git -C "$ROOT" merge --ff-only "$target_commit"
PROJECT_DIR="$ROOT" DEPLOY_ENV_FILE="$ENV_FILE" DEPLOY_COMPOSE_FILE="$COMPOSE_FILE" bash "$ROOT/deploy-server.sh"

umask 077
mkdir -p "$STATE_DIR"
printf '%s\n' "$target_commit" > "$STATE_FILE"
printf 'UPDATE PASS %s\n' "$target_commit"
