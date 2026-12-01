#!/usr/bin/env bash
# One command to run Wasla locally: the backend (Docker), the staff website and
# the patient app.
#
#   ./dev.sh          backend + website + patient app (Expo dev server)
#   ./dev.sh --web    same, but the patient app opens in the browser
#   ./dev.sh --mock   no Docker: both frontends talk to the mock API (pnpm mock)
#   ./dev.sh --phone  the patient app on a real phone (Expo Go, same network).
#                     The app finds this computer from the address it was
#                     loaded from. Set LAN_IP=... to force the QR code's address.
#   ./dev.sh --ios    the patient app in the iPhone simulator (macOS with Xcode)
#   ./dev.sh --android  the patient app in the Android emulator (Android Studio)
#   ./dev.sh --no-watch  don't rebuild the backend when its code changes
#
# Changes show up by themselves: the website and the app reload in the browser,
# and saving a file in services/ai, services/core or services/auth rebuilds and
# restarts that service (`docker compose watch`; the AI service takes seconds,
# core and auth about a minute).
#
# Ctrl+C stops the website, the app, the backend watcher and the mock. The
# Docker stack keeps running; stop it with `docker compose down`.
set -euo pipefail

cd "$(dirname "$0")"

APP_MODE=start
USE_MOCK=0
USE_PHONE=0
WATCH=1
for arg in "$@"; do
  case "$arg" in
    --web) APP_MODE=web ;;
    --mock) USE_MOCK=1 ;;
    --phone) APP_MODE=start; USE_PHONE=1 ;;
    --ios) APP_MODE=ios ;;
    --android) APP_MODE=android ;;
    --no-watch) WATCH=0 ;;
    -h|--help) sed -n '2,22p' "$0"; exit 0 ;;
    *) echo "Unknown option: $arg (try --help)" >&2; exit 1 ;;
  esac
done

pids=()
cleanup() {
  trap - INT TERM EXIT
  for pid in "${pids[@]:-}"; do
    [ -n "$pid" ] && kill "$pid" 2>/dev/null || true
  done
  wait 2>/dev/null || true
}
trap cleanup INT TERM EXIT

# Install once up front (quick when nothing changed); otherwise the website and
# the app each start pnpm's own dependency check at the same time and collide.
echo "==> Installing dependencies"
pnpm install

if [ "$USE_MOCK" = 1 ]; then
  echo "==> Starting the mock API on http://localhost:4010"
  pnpm mock &
  pids+=($!)
  export VITE_PROXY_TARGET=http://localhost:4010
  export EXPO_PUBLIC_API_URL=http://localhost:4010
else
  [ -f .env ] || { echo "==> No .env yet: copying .env.example"; cp .env.example .env; }

  echo "==> Starting the backend (docker compose)"
  docker compose up --build -d

  # The frontends must call the gateway on the port .env gives it (8080 can
  # be taken by another program, so GATEWAY_PORT may differ).
  GATEWAY_PORT=$(grep -E '^GATEWAY_PORT=' .env | tail -1 | cut -d= -f2 | tr -d '\r"' || true)
  GATEWAY_PORT=${GATEWAY_PORT:-8080}
  export VITE_PROXY_TARGET="http://localhost:$GATEWAY_PORT"
  export EXPO_PUBLIC_API_URL="http://localhost:$GATEWAY_PORT"
  # On a phone the app swaps "localhost" for the address it was loaded from
  # (apps/patient-app/lib/api.ts), so it follows network changes by itself.
  # LAN_IP only forces the address in Metro's QR code, if Expo picks a wrong one.
  if [ "$USE_PHONE" = 1 ] && [ -n "${LAN_IP:-}" ]; then
    export REACT_NATIVE_PACKAGER_HOSTNAME="$LAN_IP"
  fi
  echo "==> Gateway for the app: $EXPO_PUBLIC_API_URL"

  echo "==> Adding demo data (skipped if the database already has data)"
  if docker compose --profile demo run --rm seed >/dev/null 2>&1; then
    echo "    Demo data added."
  else
    echo "    Database already has data; left as is."
  fi

  if [ "$WATCH" = 1 ]; then
    # The rules are the `develop.watch` blocks in docker-compose.yml.
    echo "==> Watching the backend code: saving a file rebuilds that service"
    # The sed keeps only what matters ("Rebuilding ...", "... Started", errors),
    # dropping Docker's build steps and the harmless "close of closed channel"
    # panic Compose prints when it is stopped (Ctrl+C).
    docker compose watch --no-up > >(sed -u -e '/^panic: close of closed channel/,$d' \
      -e '/^#[0-9]/d' -e '/^ *$/d' -e '/ Running *$/d' -e 's/^/[backend] /') 2>&1 &
    pids+=($!)
  fi
fi

echo "==> Starting the staff website (Vite, http://localhost:5173)"
pnpm --filter @wasla/hospital-dashboard dev &
pids+=($!)

# Expo stays in the foreground so its QR code and key shortcuts work.
echo "==> Starting the patient app (Expo)"
pnpm --filter @wasla/patient-app "$APP_MODE"
