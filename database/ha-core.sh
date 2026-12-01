#!/bin/sh
set -eu
target=$(cat /ha-state/server-target)
case "$target" in primary|standby) ;; *) echo 'Invalid active server state' >&2; exit 1 ;; esac
case "${HA_NODE:-}" in primary|standby) ;; *) echo 'Invalid HA node' >&2; exit 1 ;; esac
export BACKGROUND_WORKERS_ENABLED=false
[ "$target" != "$HA_NODE" ] || export BACKGROUND_WORKERS_ENABLED=true
exec "$@"
