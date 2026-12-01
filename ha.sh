#!/bin/bash
# Controlled local HA operations. Run from Git Bash/WSL/Linux; see HA.md.
set -euo pipefail
# Container paths must stay POSIX paths under Git Bash on Windows.
export MSYS_NO_PATHCONV=1
cd "$(dirname "${BASH_SOURCE[0]}")"
project=${WASLA_HA_PROJECT:-wasla-ha}
env_file=${WASLA_HA_ENV_FILE:-.env}
[[ "$project" =~ ^[a-z0-9][a-z0-9_-]*$ ]] || { echo 'Invalid HA project name' >&2; exit 2; }
dc() { docker compose --project-name "$project" --env-file "$env_file" -f docker-compose.yml -f docker-compose.ha.yml "$@"; }
control() { dc run --rm --no-deps -T ha-control "$@"; }
healthy() {
  local service=$1 container
  container=$(dc ps -q "$service")
  [ -n "$container" ] && [ "$(docker inspect --format '{{.State.Health.Status}}' "$container")" = healthy ]
}
wait_healthy() {
  local i
  for i in {1..60}; do healthy "$1" && return 0; sleep 1; done
  echo "Service $1 did not become healthy" >&2; return 1
}
case "${1:-}" in
  up)
    dc config --quiet
    control init
    [ "$(control database-target)" = postgres ] || { echo 'Database already promoted; use the recovery runbook, not bootstrap.' >&2; exit 1; }
    dc up --detach --wait postgres gateway
    dc exec -T postgres bash /docker-entrypoint-initdb.d/ha-replication.sh
    # Build each backend image once; the standby services reuse the same images.
    # `--pull missing` (not `never`): dependencies such as MinIO are not built here,
    # so a fresh machine (CI runner) has to download their images.
    dc build auth core migrate
    dc up --no-build --pull missing --detach --wait auth core auth-standby core-standby postgres-standby
    ;;
  failover-server)
    [ "$(control server-target)" = primary ] || { echo 'Standby server already active' >&2; exit 1; }
    healthy auth-standby && healthy core-standby || { echo 'Standby servers are not ready' >&2; exit 1; }
    dc stop --timeout 15 core auth
    control promote-server
    dc up --detach --no-deps --force-recreate core-standby gateway
    wait_healthy core-standby
    wait_healthy gateway
    ;;
  failover-database)
    [ "$(control database-target)" = postgres ] || { echo 'Database already promoted' >&2; exit 1; }
    primary=$(dc ps --all --quiet postgres)
    [ -n "$primary" ] || { echo 'Cannot identify the primary to fence' >&2; exit 1; }
    healthy postgres-standby || { echo 'Standby database is not ready' >&2; exit 1; }
    control fence
    docker update --restart=no "$primary" >/dev/null
    dc stop --timeout 30 postgres
    [ "$(docker inspect --format '{{.State.Running}}' "$primary")" = false ] || { echo 'Primary is still running; promotion refused' >&2; exit 1; }
    [ "$(dc exec -T postgres-standby psql -U postgres -d postgres -Atc 'SELECT pg_is_in_recovery()')" = t ] || { echo 'Expected a recovering standby' >&2; exit 1; }
    [ "$(dc exec -T postgres-standby psql -v ON_ERROR_STOP=1 -U postgres -d postgres -Atc 'SELECT pg_promote(true, 60)')" = t ]
    control promote-database
    dc up --detach --no-deps --force-recreate gateway
    wait_healthy gateway
    for service in auth auth-standby core core-standby ai; do
      [ -z "$(dc ps --status running --quiet "$service")" ] || dc restart "$service"
    done
    echo 'Standby promoted. The former primary remains fenced. Follow HA.md before rebuilding redundancy.'
    ;;
  status)
    dc ps --all
    printf 'Database target: '; control database-target
    printf 'Server target: '; control server-target
    dc exec -T postgres-standby psql -U postgres -d postgres -c 'SELECT pg_is_in_recovery(), pg_last_wal_receive_lsn(), pg_last_wal_replay_lsn(), pg_last_xact_replay_timestamp();'
    ;;
  compose) shift; dc "$@" ;;
  *) echo 'Usage: ./ha.sh up|status|failover-server|failover-database|compose <args>' >&2; exit 2 ;;
esac
