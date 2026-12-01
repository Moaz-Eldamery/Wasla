#!/bin/bash
set -euo pipefail
: "${REPLICATION_DB_PASSWORD:?REPLICATION_DB_PASSWORD is required}"
: "${PGDATA:?PGDATA is required}"
[ "$PGDATA" = /var/lib/postgresql/data ] || { echo 'Unexpected standby PGDATA' >&2; exit 1; }
umask 077
escaped_password=$(printf '%s' "$REPLICATION_DB_PASSWORD" | sed 's/\\/\\\\/g;s/:/\\:/g')
printf 'postgres:5432:replication:wasla_replicator:%s\n' "$escaped_password" > /var/lib/postgresql/.pgpass
chown postgres:postgres /var/lib/postgresql/.pgpass
unset escaped_password
export PGPASSFILE=/var/lib/postgresql/.pgpass
mkdir -p "$PGDATA"
chown postgres:postgres "$PGDATA"
chmod 700 "$PGDATA"
if [ ! -f "$PGDATA/PG_VERSION" ]; then
  # Never erase a partially populated volume. An operator must inspect/rebuild it.
  [ -z "$(find "$PGDATA" -mindepth 1 -maxdepth 1 -print -quit)" ] || { echo 'Standby volume is not empty; refusing to overwrite it.' >&2; exit 1; }
  gosu postgres pg_basebackup --dbname='host=postgres port=5432 user=wasla_replicator passfile=/var/lib/postgresql/.pgpass' \
    --pgdata="$PGDATA" --wal-method=stream --write-recovery-conf --slot=wasla_standby --checkpoint=fast --no-password
elif [ ! -f "$PGDATA/standby.signal" ] && [ "$(cat /ha-state/database-target 2>/dev/null || printf postgres)" != postgres-standby ]; then
  echo 'Promoted data without matching routing state; refusing startup.' >&2
  exit 1
fi
exec /usr/local/bin/docker-entrypoint.sh postgres -c hot_standby=on -c max_slot_wal_keep_size=1GB
