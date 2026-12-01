#!/bin/sh
set -eu
umask 022
case "${1:-}" in
  init)
    [ -f /ha-state/database-target ] || printf 'postgres\n' > /ha-state/database-target
    [ -f /ha-state/server-target ] || printf 'primary\n' > /ha-state/server-target
    ;;
  database-target|server-target) cat "/ha-state/$1" ;;
  fence) touch /ha-state/primary-fenced ;;
  promote-database) [ -f /ha-state/primary-fenced ]; printf 'postgres-standby\n' > /ha-state/database-target ;;
  promote-server) printf 'standby\n' > /ha-state/server-target ;;
  *) echo 'Unsupported HA state operation' >&2; exit 2 ;;
esac
