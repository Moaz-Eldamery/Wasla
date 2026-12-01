#!/usr/bin/env bash
set -Eeuo pipefail

# KAN-35: Nightly compressed PostgreSQL backup for both wasla_clinical and wasla_ai.
# Recommended root/deploy cron entry on the VM (runs daily at 02:00 UTC):
#   0 2 * * * /opt/wasla/current/ops/backup-db.sh >> /var/log/wasla-backup.log 2>&1

umask 077

readonly BACKUP_DIR="${BACKUP_DIR:-/opt/wasla/backups}"
readonly RETENTION_DAYS="${RETENTION_DAYS:-14}"
readonly TIMESTAMP="$(date -u +%Y%m%dT%H%M%SZ)"

detect_postgres_container() {
  if [[ -n "${POSTGRES_CONTAINER:-}" ]]; then
    echo "$POSTGRES_CONTAINER"
    return
  fi
  for candidate in wasla-postgres-1 postgres; do
    if docker inspect --format='{{.State.Running}}' "$candidate" 2>/dev/null | grep -qx 'true'; then
      echo "$candidate"
      return
    fi
  done
  echo 'Could not find a running Postgres container (tried wasla-postgres-1, postgres). Set POSTGRES_CONTAINER.' >&2
  exit 1
}

readonly CONTAINER="$(detect_postgres_container)"
mkdir -p "$BACKUP_DIR"
chmod 700 "$BACKUP_DIR"

dump_database() {
  local db="$1"
  local out="$BACKUP_DIR/${db}_${TIMESTAMP}.dump"
  local tmp="${out}.tmp"

  echo "Backing up database ${db} from container ${CONTAINER} -> ${out}"
  docker exec "$CONTAINER" pg_dump -U postgres --format=custom --compress=6 --dbname="$db" > "$tmp"
  chmod 600 "$tmp"

  if [[ ! -s "$tmp" ]]; then
    rm -f "$tmp"
    echo "Backup file for ${db} is empty." >&2
    exit 1
  fi

  # Verify the archive header and table of contents before promoting it.
  docker exec -i "$CONTAINER" pg_restore --list < "$tmp" >/dev/null
  mv -f "$tmp" "$out"
  echo "Verified backup ${out} ($(wc -c < "$out") bytes)"
}

dump_database wasla_clinical
dump_database wasla_ai

# Prune backups older than RETENTION_DAYS.
find "$BACKUP_DIR" -maxdepth 1 -type f -name '*.dump' -mtime +"$RETENTION_DAYS" -delete

echo "Backup completed for timestamp ${TIMESTAMP} in ${BACKUP_DIR}."
