#!/usr/bin/env bash
set -euo pipefail

bundle="${1:-${BACKUP_BUNDLE:-}}"
backup_root=${BACKUP_ROOT:-private/backups/production}
if [[ -z "$bundle" ]]; then
  bundle=$(find "$backup_root" -maxdepth 1 -type d -name 'backup-*' | sort | tail -1)
fi
[[ -n "$bundle" && -d "$bundle" ]]

pnpm backup:verify "$bundle" >/dev/null

mkdir -p "$backup_root"
tmp_root=$(mktemp -d "$backup_root/.corruption-XXXXXX")
safety_suffix=$(openssl rand -hex 4)
safety_db="internal_multitable_restore_safety_${safety_suffix}"
safety_volume="internal-multitable-restore-safety-${safety_suffix}"
cleanup() {
  docker exec "${BACKUP_DATABASE_CONTAINER:-internal-multitable-postgres-dev}" dropdb -U "${BACKUP_DATABASE_USER:-internal_multitable}" --if-exists "$safety_db" >/dev/null 2>&1 || true
  docker volume rm "$safety_volume" >/dev/null 2>&1 || true
  rm -rf "$tmp_root"
}
trap cleanup EXIT

cp -R "$bundle" "$tmp_root/bundle"
printf '\ncorruption\n' >> "$tmp_root/bundle/checksums.sha256"
if pnpm backup:verify "$tmp_root/bundle" >/dev/null 2>&1; then
  echo "checksum corruption was accepted" >&2
  exit 1
fi

cp -R "$bundle" "$tmp_root/missing"
rm "$tmp_root/missing/database.dump"
if pnpm backup:verify "$tmp_root/missing" >/dev/null 2>&1; then
  echo "missing dump was accepted" >&2
  exit 1
fi

cp -R "$bundle" "$tmp_root/manifest"
printf '{}' > "$tmp_root/manifest/manifest.json"
if pnpm backup:verify "$tmp_root/manifest" >/dev/null 2>&1; then
  echo "manifest corruption was accepted" >&2
  exit 1
fi

cp -R "$bundle" "$tmp_root/dump"
printf '\ncorruption\n' >> "$tmp_root/dump/database.dump"
if pnpm backup:verify "$tmp_root/dump" >/dev/null 2>&1; then
  echo "database dump corruption was accepted" >&2
  exit 1
fi

cp -R "$bundle" "$tmp_root/archive"
printf '\ncorruption\n' >> "$tmp_root/archive/attachments.tar.gz"
if pnpm backup:verify "$tmp_root/archive" >/dev/null 2>&1; then
  echo "attachment archive corruption was accepted" >&2
  exit 1
fi

cp -R "$bundle" "$tmp_root/traversal"
mkdir -p "$tmp_root/traversal-input"
printf 'unsafe\n' > "$tmp_root/traversal-input/payload"
tar -czf "$tmp_root/traversal/attachments.tar.gz" -s ',payload,../payload,' -C "$tmp_root/traversal-input" payload
attachment_sha=$(sha256sum "$tmp_root/traversal/attachments.tar.gz" | awk '{print $1}')
jq --arg sha "$attachment_sha" '.components.attachmentArchive.sha256=$sha | .attachments.fileCount=1' "$tmp_root/traversal/manifest.json" > "$tmp_root/traversal/manifest.next"
mv "$tmp_root/traversal/manifest.next" "$tmp_root/traversal/manifest.json"
manifest_sha=$(sha256sum "$tmp_root/traversal/manifest.json" | awk '{print $1}')
dump_sha=$(sha256sum "$tmp_root/traversal/database.dump" | awk '{print $1}')
printf '%s  database.dump\n%s  attachments.tar.gz\n%s  manifest.json\n' "$dump_sha" "$attachment_sha" "$manifest_sha" > "$tmp_root/traversal/checksums.sha256"
chmod 700 "$tmp_root/traversal"
chmod 600 "$tmp_root/traversal"/*
if pnpm backup:verify "$tmp_root/traversal" >/dev/null 2>&1; then
  echo "path traversal archive was accepted" >&2
  exit 1
fi

backup_id=$(jq -r '.backupId' "$bundle/manifest.json")
restore_env=(
  "BACKUP_ROOT=$backup_root"
  "RESTORE_TARGET_DB=$safety_db"
  "RESTORE_TARGET_ATTACHMENT_VOLUME=$safety_volume"
)
if env "${restore_env[@]}" pnpm backup:restore "$bundle" >/dev/null 2>&1; then
  echo "restore without confirmation was accepted" >&2
  exit 1
fi
if env "${restore_env[@]}" RESTORE_CONFIRMATION=wrong-backup-id pnpm backup:restore "$bundle" >/dev/null 2>&1; then
  echo "restore with the wrong backup ID was accepted" >&2
  exit 1
fi

docker volume create "$safety_volume" >/dev/null
docker run --rm --user 0:0 --mount "type=volume,src=$safety_volume,dst=/target" "${BACKUP_UTILITY_IMAGE:-postgres:18.3-bookworm}" sh -c 'printf occupied > /target/occupied'
if env "${restore_env[@]}" RESTORE_CONFIRMATION="$backup_id" pnpm backup:restore "$bundle" >/dev/null 2>&1; then
  echo "non-empty attachment target was accepted" >&2
  exit 1
fi
docker volume rm "$safety_volume" >/dev/null

docker exec "${BACKUP_DATABASE_CONTAINER:-internal-multitable-postgres-dev}" createdb -U "${BACKUP_DATABASE_USER:-internal_multitable}" "$safety_db"
docker exec "${BACKUP_DATABASE_CONTAINER:-internal-multitable-postgres-dev}" psql -U "${BACKUP_DATABASE_USER:-internal_multitable}" -d "$safety_db" -c 'CREATE TABLE occupied(id integer)' >/dev/null
if env "${restore_env[@]}" RESTORE_CONFIRMATION="$backup_id" pnpm backup:restore "$bundle" >/dev/null 2>&1; then
  echo "non-empty database target was accepted" >&2
  exit 1
fi

echo "BACKUP_RESTORE_SAFETY_TEST=PASS"
