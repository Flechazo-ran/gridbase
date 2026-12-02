#!/usr/bin/env bash
set -euo pipefail

ROOT=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd -P)
FIXTURE_ROOT=$(mktemp -d)
RELEASE_ROOT="$FIXTURE_ROOT/release"

cleanup() {
  rm -rf -- "$FIXTURE_ROOT"
}
trap cleanup EXIT

mkdir -p "$RELEASE_ROOT/scripts/deployment" "$RELEASE_ROOT/scripts/backup" "$RELEASE_ROOT/bin" "$RELEASE_ROOT/empty-bundle"
cp "$ROOT/scripts/deployment/common.sh" "$ROOT/scripts/deployment/source-version.mjs" "$RELEASE_ROOT/scripts/deployment/"
cp "$ROOT/scripts/deployment/production-config.mjs" "$RELEASE_ROOT/scripts/deployment/"
cp "$ROOT/scripts/backup/backup-tool.mjs" "$ROOT/scripts/backup/backup-identity.mjs" "$RELEASE_ROOT/scripts/backup/"
cp "$ROOT/scripts/backup/restore-policy.mjs" "$RELEASE_ROOT/scripts/backup/"
cp "$ROOT/scripts/restore.sh" "$RELEASE_ROOT/scripts/restore.sh"
cp "$ROOT/docker-compose.prod.yml" "$RELEASE_ROOT/docker-compose.prod.yml"

commit="0123456789abcdef0123456789abcdef01234567"
image_tag=${commit:0:12}
printf '{"project":"internal-multitable","commit":"%s","imageTag":"%s"}\n' "$commit" "$image_tag" > "$RELEASE_ROOT/source-info.json"
printf '%s\n' \
  'POSTGRES_DB=release_fixture' \
  'POSTGRES_USER=release_fixture' \
  'POSTGRES_PASSWORD=release-fixture-password' \
  'IMAGE_TAG=ffffffffffff' > "$RELEASE_ROOT/.env.production"

cat > "$RELEASE_ROOT/bin/docker" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
if [[ "${1:-}" == "info" ]]; then exit 0; fi
if [[ "${1:-}" == "compose" && " $* " == *" ps -q postgres "* ]]; then
  printf 'release-fixture-postgres\n'
  exit 0
fi
if [[ "${1:-}" == "compose" && " $* " == *" config --format json "* ]]; then
  printf '%s\n' '{"services":{"postgres":{"environment":{"POSTGRES_DB":"release_fixture"}},"api":{"environment":{"DATABASE_URL":"postgresql://release_fixture:password@postgres:5432/release_fixture"},"volumes":[{"type":"volume","source":"attachments_data","target":"/data/attachments"}]}},"volumes":{"attachments_data":{"name":"release-fixture-attachments"}}}'
  exit 0
fi
echo "unexpected docker fixture command: $*" >&2
exit 64
EOF
chmod +x "$RELEASE_ROOT/bin/docker"

resolved_tag=$(bash -c 'source "$1/scripts/deployment/common.sh"; IMAGE_TAG=ffffffffffff; deployment_export_image_tag "$1"; printf "%s" "$IMAGE_TAG"' _ "$RELEASE_ROOT")
[[ "$resolved_tag" == "$image_tag" ]]

set +e
restore_output=$(
  cd "$RELEASE_ROOT"
  PATH="$RELEASE_ROOT/bin:$PATH" scripts/restore.sh "$RELEASE_ROOT/empty-bundle" 2>&1
)
restore_status=$?
set -e

[[ $restore_status -ne 0 ]]
[[ "$restore_output" == *'BACKUP_REQUIRED_FILE_MISSING'* ]]
[[ "$restore_output" != *'not a git repository'* ]]
[[ "$restore_output" != *'git rev-parse'* ]]

if rg -n '(^|[^[:alnum:]_])exit1([^[:alnum:]_]|$)' "$ROOT/scripts/restore.sh"; then
  echo "restore.sh contains invalid exit1 spelling" >&2
  exit 1
fi

printf 'RELEASE_WRAPPER_TEST=PASS\n'
