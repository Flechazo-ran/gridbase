#!/usr/bin/env bash
set -euo pipefail

ENV_FILE="${1:-.env.production}"
COMPOSE_FILE="${COMPOSE_FILE:-docker-compose.prod.yml}"
ROOT=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd -P)

if [[ ! -f "$ENV_FILE" ]]; then
  echo "bootstrap verification failed: environment file not found: $ENV_FILE" >&2
  exit 1
fi

# shellcheck source=scripts/deployment/common.sh
source "$ROOT/scripts/deployment/common.sh"
deployment_export_image_tag "$ROOT"

docker compose --env-file "$ENV_FILE" -f "$COMPOSE_FILE" run --rm business-bootstrap \
  node dist/bootstrap/business-bootstrap.cli.js verify
