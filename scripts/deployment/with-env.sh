#!/usr/bin/env bash
set -euo pipefail

ROOT=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd -P)

if (( $# < 2 )); then
  echo "Usage: scripts/deployment/with-env.sh <environment-file> <command> [args...]" >&2
  exit 2
fi

env_file=$1
shift

# shellcheck source=scripts/deployment/common.sh
source "$ROOT/scripts/deployment/common.sh"
deployment_load_dotenv_file "$env_file"

exec "$@"
