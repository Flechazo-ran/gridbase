#!/usr/bin/env bash
set -euo pipefail
exec node scripts/backup/backup-tool.mjs verify "${1:-${BACKUP_BUNDLE:-}}"
