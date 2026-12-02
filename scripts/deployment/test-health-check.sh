#!/usr/bin/env bash
set -euo pipefail
ROOT=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd -P)
fixture=$(mktemp -d)
trap 'rm -rf -- "$fixture"' EXIT
cat > "$fixture/env" <<'EOF'
POSTGRES_DB=testdb
POSTGRES_USER=testuser
POSTGRES_PASSWORD=Abc123_random_35_chars_xxxxxxxxx
DATABASE_URL=postgresql://testuser:pw@127.0.0.1:5432/testdb
WEB_ORIGIN=http://example.invalid
API_ORIGIN=http://example.invalid
SESSION_SECRET=Secret_random_42_chars_xxxxxxxxxxxxxxxxx
FILE_STORAGE_ROOT=/tmp
EOF
set +e
HEALTH_CHECK_MODE=standalone HEALTH_ENV_FILE="$fixture/env" bash "$ROOT/scripts/health-check.sh" --mode standalone >"$fixture/out" 2>&1
set -e
grep -Fq 'Environment POSTGRES_PASSWORD PASS' "$fixture/out"
grep -Fq 'Environment SESSION_SECRET PASS' "$fixture/out"
! grep -Fq 'Abc123_random' "$fixture/out"
! grep -Fq 'Secret_random' "$fixture/out"
sed -i '' 's/SESSION_SECRET=.*/SESSION_SECRET=change-me/' "$fixture/env"
sed -i '' 's/POSTGRES_PASSWORD=.*/POSTGRES_PASSWORD=your-password/' "$fixture/env"
set +e
HEALTH_CHECK_MODE=standalone HEALTH_ENV_FILE="$fixture/env" bash "$ROOT/scripts/health-check.sh" --mode standalone >"$fixture/placeholder" 2>&1
set -e
grep -Fq 'Environment SESSION_SECRET FAIL' "$fixture/placeholder"
grep -Fq 'Environment POSTGRES_PASSWORD FAIL' "$fixture/placeholder"
sed -i '' '/SESSION_SECRET=/d' "$fixture/env"
set +e
HEALTH_CHECK_MODE=standalone HEALTH_ENV_FILE="$fixture/env" bash "$ROOT/scripts/health-check.sh" --mode standalone >"$fixture/missing" 2>&1
set -e
grep -Fq 'Environment SESSION_SECRET FAIL' "$fixture/missing"
printf 'HEALTH_CHECK_TEST=PASS\n'
