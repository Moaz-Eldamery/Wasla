#!/bin/bash
# Cleanup applies ONLY to this fresh synthetic test project.
set -euo pipefail
export MSYS_NO_PATHCONV=1
cd "$(dirname "${BASH_SOURCE[0]}")"
export WASLA_HA_PROJECT=wasla-kan63-smoke WASLA_HA_ENV_FILE=.env.example
export GATEWAY_PORT=18080 KUMA_PORT=13002 PUSH_ENABLED=false EXPO_ACCESS_TOKEN=
export POSTGRES_PASSWORD=fake-postgres-password MIGRATOR_DB_PASSWORD=fake-migrator-password
export AUTH_DB_PASSWORD=fake-auth-password CORE_DB_PASSWORD=fake-core-password AI_DB_PASSWORD=fake-ai-password REPLICATION_DB_PASSWORD=fake-replication-password
export MINIO_ROOT_USER=wasla-minio MINIO_ROOT_PASSWORD=fake-minio-password MINIO_RESULTS_BUCKET=wasla-results
dc() { bash ./ha.sh compose "$@"; }
[ -z "$(dc ps --all --quiet)" ] || { echo 'Smoke project already exists; refusing to reuse data.' >&2; exit 1; }
[ -z "$(docker volume ls -q --filter label=com.docker.compose.project=wasla-kan63-smoke)" ] || { echo 'Smoke volumes already exist; inspect them first.' >&2; exit 1; }
cleanup() { dc down --volumes --remove-orphans; }
trap cleanup EXIT
bash ./ha.sh up
[ "$(dc exec -T postgres-standby psql -U postgres -d postgres -Atc 'SELECT pg_is_in_recovery()')" = t ]
if dc exec -T postgres-standby psql -v ON_ERROR_STOP=1 -U postgres -d wasla_clinical -c 'CREATE TABLE public.ha_refuse_write(id integer)'; then
  echo 'Standby accepted a write' >&2; exit 1
fi
dc exec -T core-standby node -e 'if(!require("fs").readFileSync("/proc/1/environ","utf8").split("\0").includes("BACKGROUND_WORKERS_ENABLED=false"))process.exit(1)'
base=http://127.0.0.1:18080
json_field() { node -e 'let b="";process.stdin.on("data",c=>b+=c).on("end",()=>{const v=JSON.parse(b)[process.argv[1]];if(typeof v!=="string")process.exit(1);process.stdout.write(v)})' "$1"; }
post() { curl --fail --silent --show-error -X POST "$base$1" -H 'Content-Type: application/json' -d "$2"; }
code=$(post /auth/register '{"name":"Synthetic HA Patient","phone":"+201000000061","password":"synthetic-ha-password"}' | json_field simulatedCode)
post /auth/verify-phone "{\"phone\":\"+201000000061\",\"code\":\"$code\"}" >/dev/null
token=$(post /auth/login '{"phone":"+201000000061","password":"synthetic-ha-password"}' | json_field token)
check_session() {
  local i
  for i in {1..60}; do
    if curl --fail --silent "$base/auth/me" -H "Authorization: Bearer $token" >/dev/null &&
       curl --fail --silent "$base/me/appointments" -H "Authorization: Bearer $token" >/dev/null; then return 0; fi
    sleep 1
  done
  echo 'Existing session did not recover' >&2; return 1
}
check_session
dc exec -T postgres psql -v ON_ERROR_STOP=1 -U postgres -d wasla_ai -c 'CREATE TABLE public.ha_smoke(id integer PRIMARY KEY); INSERT INTO public.ha_smoke VALUES (61);' >/dev/null
for i in {1..60}; do
  value=$(dc exec -T postgres-standby psql -U postgres -d wasla_ai -Atc 'SELECT id FROM public.ha_smoke' 2>/dev/null || true)
  [ "$value" != 61 ] || break
  sleep 1
done
[ "$value" = 61 ]
bash ./ha.sh failover-server
check_session
dc exec -T core-standby node -e 'if(!require("fs").readFileSync("/proc/1/environ","utf8").split("\0").includes("BACKGROUND_WORKERS_ENABLED=true"))process.exit(1)'
primary=$(dc ps --all --quiet postgres)
dc kill postgres
bash ./ha.sh failover-database
check_session
[ "$(dc exec -T postgres-standby psql -U postgres -d postgres -Atc 'SELECT pg_is_in_recovery()')" = f ]
[ "$(dc exec -T postgres-standby psql -U postgres -d wasla_ai -Atc 'SELECT id FROM public.ha_smoke')" = 61 ]
dc exec -T postgres-standby psql -v ON_ERROR_STOP=1 -U postgres -d wasla_ai -c 'INSERT INTO public.ha_smoke VALUES (63);' >/dev/null
docker start "$primary" >/dev/null
[ "$(docker wait "$primary")" != 0 ]
docker logs "$primary" 2>&1 | grep -q 'Primary is fenced after failover'
[ "$(curl --silent --output /dev/null --write-out '%{http_code}' "$base/me/appointments" -H 'X-User-Type: STAFF' -H 'X-User-Roles: ADMIN')" = 401 ]
echo 'HA smoke passed: read-only streaming standby, server failover, database crash/promotion, sessions, both databases and durable primary fence.'
