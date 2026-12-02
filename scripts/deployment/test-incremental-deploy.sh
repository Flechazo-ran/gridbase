#!/usr/bin/env bash
set -euo pipefail
ROOT=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd -P)
deploy="$ROOT/deploy-server.sh"
grep -Fq 'private/deployment-state.json' "$deploy"
grep -Fq -- '--force' "$deploy"
grep -Fq 'diff --name-only "$state_commit" "$current_commit"' "$deploy"
! grep -Fq 'HEAD~1' "$deploy"
grep -Fq 'No application deployment required.' "$deploy"
grep -Fq 'deployment_sync_image_tag "$ENV_FILE" "$old_env_tag"' "$deploy"
grep -Fq 'export IMAGE_TAG="$old_env_tag"' "$deploy"
grep -Fq 'export WEB_IMAGE_TAG="$old_web_tag"' "$deploy"
grep -Fq 'export IMAGE_TAG="$candidate_tag"' "$deploy"
grep -Fq 'export WEB_IMAGE_TAG="$candidate_tag"' "$deploy"
grep -Fq 'write_state "${current_commit:-$source_commit}" "$configured_tag" "$configured_web_tag"' "$deploy"
grep -Fq 'deployment_dotenv_value "$ENV_FILE" "$key"' "$ROOT/scripts/health-check.sh"
grep -Fq 'deployment_value_is_placeholder' "$ROOT/scripts/health-check.sh"
# shellcheck source=scripts/deployment/common.sh
source "$ROOT/scripts/deployment/common.sh"
deployment_reset_plan; deployment_classify_changed_file docs/deployment/README.md
[[ "$web$api$migrate" == falsefalsefalse ]]
deployment_reset_plan; deployment_classify_changed_file apps/web/src/page.tsx
[[ "$web$api$migrate" == truefalsefalse ]]
deployment_reset_plan; deployment_classify_changed_file apps/api/src/main.ts
[[ "$web$api$migrate" == falsetruefalse ]]
deployment_reset_plan; deployment_classify_changed_file apps/api/prisma/schema.prisma
[[ "$web$api$migrate" == falsetruetrue ]]
deployment_reset_plan; deployment_classify_changed_file packages/shared/src/index.ts
[[ "$web$api$migrate" == truetruefalse ]]
fixture=$(mktemp)
trap 'rm -f -- "$fixture"' EXIT
printf 'POSTGRES_DB=testdb\nPOSTGRES_USER=testuser\n' > "$fixture"
[[ "$(deployment_require_dotenv_value "$fixture" POSTGRES_DB)" == testdb ]]
deployment_require_dotenv_value "$fixture" POSTGRES_USER >/dev/null
! deployment_require_dotenv_value "$fixture" SESSION_SECRET >/dev/null 2>&1
! bash "$deploy" --unknown >/dev/null 2>&1
printf 'INCREMENTAL_DEPLOY_TEST=PASS\n'
