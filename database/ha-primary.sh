#!/bin/bash
set -euo pipefail
if [ -e /ha-state/primary-fenced ]; then
  echo 'Primary is fenced after failover. Rebuild it as a standby; refusing a writable restart.' >&2
  exit 1
fi
exec /usr/local/bin/docker-entrypoint.sh "$@"
