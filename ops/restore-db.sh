#!/usr/bin/env bash
set -Eeuo pipefail

# KAN-35: Restore (or verify-restore) PostgreSQL backups created by ops/backup-db.sh.
#
# Usage:
#   # Safe restore drill into temporary databases (drops them after verification):
#   BACKUP_DIR=/opt/wasla/backups ./ops/restore-db.sh --verify-only [TIMESTAMP]
#
#   # Full restore into live databases (destructive - stops nothing automatically):
#   BACKUP_DIR=/opt/wasla/backups ./ops/restore-db.sh --apply TIMESTAMP

readonly MODE="${1:---verify-only}"
readonly REQUESTED_TS="${2:-}"
readonly BACKUP_DIR="${BACKUP_DIR:-/opt/wasla/backups}"

if [[ "$MODE" != "--verify-only" && "$MODE" != "--apply" ]]; then
  echo "Usage: $0 [--verify-only|--apply] [TIMESTAMP]" >&2
  exit 1
fi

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

latest_timestamp() {
  local latest
  latest="$(find "$BACKUP_DIR" -maxdepth 1 -type f -name 'wasla_clinical_*.dump' | sort | tail -n 1)"
  if [[ -z "$latest" ]]; then
    echo "No wasla_clinical_*.dump backups found in ${BACKUP_DIR}." >&2
    exit 1
  fi
  basename "$latest" | sed -E 's/^wasla_clinical_(.+)\.dump$/\1/'
}

readonly TS="${REQUESTED_TS:-$(latest_timestamp)}"
readonly CLINICAL_DUMP="$BACKUP_DIR/wasla_clinical_${TS}.dump"
readonly AI_DUMP="$BACKUP_DIR/wasla_ai_${TS}.dump"

for f in "$CLINICAL_DUMP" "$AI_DUMP"; do
  if [[ ! -s "$f" ]]; then
    echo "Missing or empty dump file: $f" >&2
    exit 1
  fi
done

psql_exec() {
  local db="$1"
  shift
  docker exec "$CONTAINER" psql -v ON_ERROR_STOP=1 -U postgres -d "$db" "$@"
}

if [[ "$MODE" == "--verify-only" ]]; then
  readonly VERIFY_CLINICAL="wasla_clinical_restore_verify"
  readonly VERIFY_AI="wasla_ai_restore_verify"

  cleanup() {
    psql_exec postgres -c "DROP DATABASE IF EXISTS ${VERIFY_CLINICAL};" >/dev/null 2>&1 || true
    psql_exec postgres -c "DROP DATABASE IF EXISTS ${VERIFY_AI};" >/dev/null 2>&1 || true
  }
  trap cleanup EXIT

  cleanup
  psql_exec postgres -c "CREATE DATABASE ${VERIFY_CLINICAL};"
  psql_exec postgres -c "CREATE DATABASE ${VERIFY_AI};"
  psql_exec "$VERIFY_AI" -c "CREATE EXTENSION IF NOT EXISTS vector;"

  echo "Restoring ${CLINICAL_DUMP} into temporary DB ${VERIFY_CLINICAL}..."
  docker exec -i "$CONTAINER" pg_restore -U postgres --no-owner --no-privileges --dbname="$VERIFY_CLINICAL" < "$CLINICAL_DUMP"

  echo "Restoring ${AI_DUMP} into temporary DB ${VERIFY_AI}..."
  docker exec -i "$CONTAINER" pg_restore -U postgres --no-owner --no-privileges --dbname="$VERIFY_AI" < "$AI_DUMP"

  # Compare key table row counts between live wasla_clinical and restored copy.
  for table in auth.accounts core.departments core.clinics core.appointments core.audit_log; do
    live_count="$(psql_exec wasla_clinical -tAc "SELECT count(*) FROM ${table};")"
    restored_count="$(psql_exec "$VERIFY_CLINICAL" -tAc "SELECT count(*) FROM ${table};")"
    echo "Table ${table}: live=${live_count}, restored=${restored_count}"
    if [[ "$live_count" != "$restored_count" ]]; then
      echo "Row count mismatch on ${table}: live=${live_count} vs restored=${restored_count}" >&2
      exit 1
    fi
  done

  # Verify wasla_ai migration table restored cleanly.
  ai_migrations="$(psql_exec "$VERIFY_AI" -tAc "SELECT count(*) FROM public._prisma_migrations;")"
  echo "wasla_ai _prisma_migrations restored rows: ${ai_migrations}"
  if [[ "$ai_migrations" -lt 1 ]]; then
    echo "Expected at least 1 restored migration row in wasla_ai." >&2
    exit 1
  fi

  echo "Restore verification PASSED for backup timestamp ${TS}."
  exit 0
fi

# --apply mode: destructive restore into live databases.
if [[ -z "$REQUESTED_TS" ]]; then
  echo "Explicit TIMESTAMP is required when using --apply." >&2
  exit 1
fi

echo "Applying restore for timestamp ${TS} into live wasla_clinical and wasla_ai..."
docker exec -i "$CONTAINER" pg_restore -U postgres --clean --if-exists --no-owner --no-privileges --dbname=wasla_clinical < "$CLINICAL_DUMP"
docker exec -i "$CONTAINER" pg_restore -U postgres --clean --if-exists --no-owner --no-privileges --dbname=wasla_ai < "$AI_DUMP"
echo "Live restore completed for timestamp ${TS}."
