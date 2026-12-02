#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)

"$SCRIPT_DIR/stop_web.sh"
"$SCRIPT_DIR/stop_api.sh"
