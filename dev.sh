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
#   ./dev.sh --clock "2026-12-02 10:00"
#                     demo clock, for recording a demo: the whole system (backend,
#                     website, app) runs as if it were that Cairo date and time,
#                     and keeps ticking from it. The demo data is reloaded around
#                     it (the local clinical database is wiped and seeded again).
#                     Kept in .env until `--clock now` goes back to the real time
#                     (and reloads the demo data around now). Never in production.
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
CLOCK=
while [ $# -gt 0 ]; do
  arg=$1
  case "$arg" in
    --web) APP_MODE=web ;;
    --mock) USE_MOCK=1 ;;
    --phone) APP_MODE=start; USE_PHONE=1 ;;
    --ios) APP_MODE=ios ;;
    --android) APP_MODE=android ;;
    --no-watch) WATCH=0 ;;
    --clock=*) CLOCK=${arg#--clock=} ;;
    --clock)
      [ $# -ge 2 ] || { echo '--clock needs a Cairo date and time, e.g. --clock "2026-12-02 10:00" (or --clock now)' >&2; exit 1; }
      CLOCK=$2; shift ;;
    -h|--help) sed -n '2,28p' "$0"; exit 0 ;;
    *) echo "Unknown option: $arg (try --help)" >&2; exit 1 ;;
  esac
  shift
done
[ -z "$CLOCK" ] || [ "$USE_MOCK" = 0 ] || { echo "--clock needs the real backend; it can't be used with --mock." >&2; exit 1; }

# The demo clock's offset from the real time, in ms, for a Cairo "YYYY-MM-DD
# HH:MM" (0 for "now"). Egypt has daylight saving time, so the offset is found
# from Cairo's own rules, not a fixed UTC+2.
demo_clock_offset() {
  node -e '
    const value = process.argv[1].trim();
    if (value === "now") { console.log(0); process.exit(0); }
    const m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{1,2}):(\d{2})$/.exec(value);
    const fail = () => { console.error(`--clock: "${value}" is not a Cairo date and time like "2026-12-02 10:00" (or "now").`); process.exit(1); };
    if (!m) fail();
    const fmt = new Intl.DateTimeFormat("en-US", { timeZone: "Africa/Cairo", hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" });
    const parts = (t) => Object.fromEntries(fmt.formatToParts(new Date(t)).map((x) => [x.type, x.value]));
    const offsetAt = (t) => { const p = parts(t); return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) - Math.floor(t / 1000) * 1000; };
    const wall = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]);
    const instant = wall - offsetAt(wall - offsetAt(wall));
    const back = parts(instant);
    if (`${back.year}-${back.month}-${back.day} ${back.hour}:${back.minute}` !== `${m[1]}-${m[2]}-${m[3]} ${m[4].padStart(2, "0")}:${m[5]}`) fail();
    console.log(instant - Date.now());
  ' -- "$1"
}

# The current demo time in Cairo, for the messages below.
demo_clock_now() {
  node -e 'console.log(new Date(Date.now() + Number(process.argv[1])).toLocaleString("en-GB", { timeZone: "Africa/Cairo", dateStyle: "full", timeStyle: "short" }))' -- "$1"
}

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

  # The demo clock lives in .env, so a restart (or a plain `docker compose up`)
  # keeps the same demo time. --clock sets it; --clock now removes it.
  if [ -n "$CLOCK" ]; then
    offset=$(demo_clock_offset "$CLOCK")
    grep -v '^DEMO_CLOCK_OFFSET_MS=' .env > .env.tmp || true
    [ "$offset" = 0 ] || echo "DEMO_CLOCK_OFFSET_MS=$offset" >> .env.tmp
    mv .env.tmp .env
  fi
  DEMO_CLOCK_OFFSET_MS=$(grep -E '^DEMO_CLOCK_OFFSET_MS=' .env | tail -1 | cut -d= -f2 | tr -d '\r"' || true)
  export DEMO_CLOCK_OFFSET_MS
  export VITE_DEMO_CLOCK_OFFSET_MS="$DEMO_CLOCK_OFFSET_MS"
  export EXPO_PUBLIC_DEMO_CLOCK_OFFSET_MS="$DEMO_CLOCK_OFFSET_MS"
  if [ -n "$DEMO_CLOCK_OFFSET_MS" ]; then
    echo "==> Demo clock ON: it is now $(demo_clock_now "$DEMO_CLOCK_OFFSET_MS") in Wasla (./dev.sh --clock now to go back)"
  fi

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

  if [ -n "$CLOCK" ]; then
    # A new clock needs a hospital built around it: wipe the local clinical
    # database (the AI database is kept) and seed it again below.
    echo "==> Reloading the demo data around the new time (wipes the local clinical database)"
    docker compose stop auth core >/dev/null
    docker compose exec -T postgres bash /docker-entrypoint-initdb.d/init.sh --reset-clinical >/dev/null
    docker compose run --rm migrate >/dev/null
  fi

  echo "==> Adding demo data (skipped if the database already has data)"
  if seed_output=$(docker compose --profile demo run --build --rm seed 2>&1); then
    echo "    Demo data added."
  elif grep -q 'This database already has accounts or departments' <<<"$seed_output"; then
    echo "    Database already has data; left as is."
  else
    printf '%s\n' "$seed_output" >&2
    echo "!!  The demo data couldn't be loaded. The error is shown above." >&2
    exit 1
  fi

  if [ -n "$CLOCK" ]; then
    docker compose up -d auth core >/dev/null
    echo "    Waiting for auth and core to start"
    for service in auth core; do
      for _ in $(seq 1 120); do
        [ "$(docker inspect -f '{{.State.Health.Status}}' "$(docker compose ps -q "$service")" 2>/dev/null)" = healthy ] && break
        sleep 1
      done
    done
    echo "    Log in again: the demo accounts were recreated (password demo-password)."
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
# A new clock is compiled into the app's bundle, so Metro's cache is cleared.
if [ -n "$CLOCK" ]; then
  pnpm --filter @wasla/patient-app "$APP_MODE" --clear
else
  pnpm --filter @wasla/patient-app "$APP_MODE"
fi
