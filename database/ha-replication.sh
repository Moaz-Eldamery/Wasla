#!/bin/bash
# Idempotent setup, also explicitly run by ha.sh for an existing primary volume.
set -euo pipefail
: "${REPLICATION_DB_PASSWORD:?REPLICATION_DB_PASSWORD is required}"
psql -v ON_ERROR_STOP=1 -U postgres -d postgres -v replication_pw="$REPLICATION_DB_PASSWORD" <<'SQL'
SELECT 'CREATE ROLE wasla_replicator LOGIN REPLICATION' WHERE NOT EXISTS
 (SELECT 1 FROM pg_roles WHERE rolname = 'wasla_replicator') \gexec
ALTER ROLE wasla_replicator LOGIN REPLICATION PASSWORD :'replication_pw';
SELECT pg_create_physical_replication_slot('wasla_standby') WHERE NOT EXISTS
 (SELECT 1 FROM pg_replication_slots WHERE slot_name = 'wasla_standby');
SQL
rule='host replication wasla_replicator samenet scram-sha-256'
if ! grep -Fqx "$rule" "$PGDATA/pg_hba.conf"; then
  printf '\n%s\n' "$rule" >> "$PGDATA/pg_hba.conf"
fi
psql -v ON_ERROR_STOP=1 -U postgres -d postgres -c 'SELECT pg_reload_conf();' >/dev/null
