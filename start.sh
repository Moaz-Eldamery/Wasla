#!/usr/bin/env bash
# Run all of Wasla with one command, on macOS, Linux or Windows (Git Bash):
#
#   ./start.sh            set everything up, then open the staff website and the
#                         patient app in your browser
#   ./start.sh --ios      the patient app in the iPhone simulator instead
#                         (macOS with Xcode)
#   ./start.sh --android  the patient app in the Android emulator instead
#                         (Android Studio with a virtual device)
#   ./start.sh --phone    the patient app on your own phone (Expo Go, scan the QR)
#   ./start.sh --no-ai    skip the local AI models (the AI features say they are
#                         unavailable; everything else works)
#   ./start.sh --clock "2026-12-02 10:00"
#                         demo clock for recording a demo: everything runs as if it
#                         were that Cairo date and time, with the demo data reloaded
#                         around it (see ./dev.sh --help); --clock now goes back
#
# Safe to run again and again. It checks what's needed (Docker, Node, pnpm),
# fills in .env, gets the free local AI models (Ollama), builds and starts the
# backend in Docker, loads the demo data, the chatbot's knowledge base and the
# wait-time model, then hands over to ./dev.sh. Ctrl+C stops the website
# and the app; the backend keeps running (`docker compose down` stops it).
set -euo pipefail

cd "$(dirname "$0")"

SKIP_AI=0
APP=--web
CLOCK_ARGS=()
while [ $# -gt 0 ]; do
  arg=$1
  case "$arg" in
    --no-ai) SKIP_AI=1 ;;
    --ios|--android|--phone|--web) APP=$arg ;;
    --clock=*) CLOCK_ARGS=(--clock "${arg#--clock=}") ;;
    --clock)
      [ $# -ge 2 ] || { echo '--clock needs a Cairo date and time, e.g. --clock "2026-12-02 10:00" (or --clock now)' >&2; exit 1; }
      CLOCK_ARGS=(--clock "$2"); shift ;;
    -h|--help) sed -n '2,22p' "$0"; exit 0 ;;
    *) echo "Unknown option: $arg (try --help)" >&2; exit 1 ;;
  esac
  shift
done

step() { printf '\n==> %s\n' "$*"; }
note() { printf '    %s\n' "$*"; }
fail() { printf '\n!!  %s\n' "$*" >&2; exit 1; }

case "$(uname -s)" in
  Darwin) OS=mac ;;
  MINGW*|MSYS*|CYGWIN*) OS=windows ;;
  *) OS=linux ;;
esac

open_url() {
  case "$OS" in
    mac) open "$1" ;;
    windows) cmd.exe //c start "" "$1" ;;
    *) command -v xdg-open >/dev/null && xdg-open "$1" >/dev/null 2>&1 || note "Open $1 in your browser." ;;
  esac
}

# Reads a value from .env (last one wins), without the surrounding quotes.
env_value() {
  grep -E "^$1=" .env 2>/dev/null | tail -1 | cut -d= -f2- | tr -d '\r"' || true
}

wait_for() { # wait_for <seconds> <command...>
  local seconds=$1; shift
  for _ in $(seq 1 "$seconds"); do "$@" >/dev/null 2>&1 && return 0; sleep 1; done
  return 1
}

# ------------------------------------------------------------------ 1. tools
step "Checking the tools Wasla needs"
command -v docker >/dev/null || fail "Docker isn't installed. Install Docker Desktop (https://www.docker.com/products/docker-desktop/), then run this again."
docker compose version >/dev/null 2>&1 || fail "Docker Compose v2 is missing. Update Docker Desktop, then run this again."
command -v node >/dev/null || fail "Node.js isn't installed. Install Node $(cat .nvmrc) LTS (https://nodejs.org), then run this again."
NODE_MAJOR=$(node -p 'process.versions.node.split(".")[0]')
[ "$NODE_MAJOR" -ge "$(cat .nvmrc)" ] || fail "Node $(node -v) is too old: Wasla needs Node $(cat .nvmrc) or newer (https://nodejs.org)."
if ! command -v pnpm >/dev/null; then
  note "pnpm is missing: turning it on with corepack (comes with Node)."
  corepack enable >/dev/null 2>&1 || fail "Couldn't turn on pnpm. Run 'corepack enable' (as administrator on Windows), then run this again."
fi
note "Docker, Node $(node -v) and pnpm are ready."

case "$APP" in
  --ios)
    [ "$OS" = mac ] || fail "The iPhone simulator only runs on a Mac. Use ./start.sh (browser) or --android."
    xcrun simctl list devices available 2>/dev/null | grep -q iPhone \
      || fail "The iPhone simulator needs Xcode: install it from the App Store, open it once, then run this again."
    note "The iPhone simulator is ready."
    ;;
  --android)
    SDK=${ANDROID_HOME:-${ANDROID_SDK_ROOT:-}}
    [ -n "$SDK" ] || case "$OS" in
      mac) SDK="$HOME/Library/Android/sdk" ;;
      windows) SDK="${LOCALAPPDATA:-}/Android/Sdk" ;;
      *) SDK="$HOME/Android/Sdk" ;;
    esac
    [ -x "$SDK/emulator/emulator" ] || [ -x "$SDK/emulator/emulator.exe" ] \
      || fail "The Android emulator needs Android Studio (https://developer.android.com/studio). Install it, then create a virtual device (Device Manager), and run this again."
    [ -n "$("$SDK/emulator/emulator" -list-avds 2>/dev/null)" ] \
      || fail "Android Studio has no virtual device yet: open it, Device Manager, create one, then run this again."
    export ANDROID_HOME="$SDK"
    export PATH="$SDK/platform-tools:$SDK/emulator:$PATH"
    note "The Android emulator is ready."
    ;;
esac

# ------------------------------------------------------------------ 2. Docker running
if ! docker info >/dev/null 2>&1; then
  step "Starting Docker"
  case "$OS" in
    mac) open -a Docker ;;
    windows) "/c/Program Files/Docker/Docker/Docker Desktop.exe" >/dev/null 2>&1 & ;;
    *) fail "Docker isn't running. Start it (for example 'sudo systemctl start docker'), then run this again." ;;
  esac
  wait_for 180 docker info || fail "Docker didn't start within 3 minutes. Start Docker Desktop yourself, then run this again."
  note "Docker is running."
fi

# ------------------------------------------------------------------ 3. .env
step "Checking the settings (.env)"
if [ ! -f .env ]; then
  cp .env.example .env
  note "Created .env from .env.example (fake passwords, free local AI models)."
else
  added=()
  while IFS= read -r line; do
    key=${line%%=*}
    if ! grep -qE "^$key=" .env; then
      [ ${#added[@]} -eq 0 ] && printf '\n# Added by start.sh from .env.example\n' >> .env
      printf '%s\n' "$line" >> .env
      added+=("$key")
    fi
  done < <(grep -E '^[A-Z_]+=' .env.example)
  if [ ${#added[@]} -gt 0 ]; then note "Added missing settings: ${added[*]}"; else note ".env is complete."; fi
fi

# ------------------------------------------------------------------ 4. local AI models
LLM_PROVIDER=$(env_value LLM_PROVIDER)
EMBEDDING_PROVIDER=$(env_value EMBEDDING_PROVIDER)
AI_READY=1
if [ "$SKIP_AI" = 1 ]; then
  AI_READY=0
  note "Skipping the AI models (--no-ai)."
elif [ "$LLM_PROVIDER" = ollama ] || [ "$EMBEDDING_PROVIDER" = ollama ]; then
  step "Getting the free local AI models (Ollama)"
  if ! command -v ollama >/dev/null; then
    AI_READY=0
    note "Ollama isn't installed, so the AI features will say they're unavailable"
    note "(everything else works). To add them: install Ollama from https://ollama.com,"
    note "then run ./start.sh again."
  else
    if ! ollama list >/dev/null 2>&1; then
      note "Starting Ollama."
      case "$OS" in
        mac) open -a Ollama 2>/dev/null || (ollama serve >/dev/null 2>&1 &) ;;
        *) (ollama serve >/dev/null 2>&1 &) ;;
      esac
      wait_for 60 ollama list || { AI_READY=0; note "Ollama didn't start; the AI features will say they're unavailable."; }
    fi
    if [ "$AI_READY" = 1 ]; then
      for model in "$(env_value OLLAMA_MODEL)" "$(env_value OLLAMA_EMBEDDING_MODEL)"; do
        [ -n "$model" ] || continue
        if ollama list | awk '{print $1}' | grep -qE "^${model}(:latest)?$"; then
          note "$model is ready."
        else
          note "Downloading $model (a few GB the first time; later runs skip this)."
          ollama pull "$model" || { AI_READY=0; note "Couldn't download $model; the AI features will say they're unavailable."; }
        fi
      done
    fi
  fi
else
  note "Using the AI providers in .env ($LLM_PROVIDER / $EMBEDDING_PROVIDER)."
fi

# ------------------------------------------------------------------ 5. backend
step "Building and starting the backend (the first time takes a few minutes)"
# A database created before the AI database's permissions existed can't be
# migrated (database/ai/README.md). The fix also clears the AI service's table
# grants, so it may only run on a database the AI migrations never reached:
# exactly when the migration user can't connect to wasla_ai yet.
docker compose up -d postgres >/dev/null
wait_for 120 docker compose exec -T postgres pg_isready -U postgres || fail "The database didn't start. See 'docker compose logs postgres'."
can_migrate=$(docker compose exec -T postgres psql -U postgres -d postgres -At \
  -c "select has_database_privilege('wasla_migrator', 'wasla_ai', 'CONNECT')" 2>/dev/null | tr -d '\r' || true)
if [ "$can_migrate" = f ]; then
  note "Giving the AI database its migration permissions (older database volume)."
  docker compose exec -T postgres psql -q -v ON_ERROR_STOP=1 -U postgres -d postgres \
    -f /etc/wasla/ai-migrator-permissions.sql >/dev/null || fail "Couldn't set the AI database permissions."
fi

if ! docker compose up --build -d 2>&1 | tee /tmp/wasla-start-build.log | grep -E '^ ?(✔|Container|Image)' | tail -3; then :; fi
if grep -qE 'failed to solve|did not complete successfully|Error response' /tmp/wasla-start-build.log; then
  if grep -q 'denied' /tmp/wasla-start-build.log; then
    fail "Docker was refused downloading a build image. This usually means an expired saved login: run 'docker logout ghcr.io', then ./start.sh again."
  fi
  fail "The backend didn't build or start. The details are in /tmp/wasla-start-build.log."
fi
for service in auth core; do
  wait_for 180 sh -c "[ \"\$(docker inspect -f '{{.State.Health.Status}}' \$(docker compose ps -q $service))\" = healthy ]" \
    || fail "The $service service didn't become healthy. See 'docker compose logs $service'."
done
note "Backend is up on http://localhost:$(env_value GATEWAY_PORT | grep . || echo 8080)."

step "Loading the demo hospital (skipped if it's already there)"
if [ ${#CLOCK_ARGS[@]} -gt 0 ]; then
  note "Demo clock: ./dev.sh reloads the demo data around the chosen time next."
elif seed_output=$(docker compose --profile demo run --build --rm seed 2>&1); then
  note "Demo data added."
elif grep -q 'This database already has accounts or departments' <<<"$seed_output"; then
  note "The database already has data; left as is."
else
  printf '%s\n' "$seed_output" >&2
  fail "The demo data couldn't be loaded. The error is shown above."
fi

if [ "$AI_READY" = 1 ]; then
  step "Preparing the AI features"
  wait_for 120 sh -c "[ \"\$(docker inspect -f '{{.State.Health.Status}}' \$(docker compose ps -q ai))\" = healthy ]" || note "The AI service is still starting."
  if out=$(docker compose exec -T ai python -m app.admin_chatbot.sync_knowledge_base 2>&1); then
    note "Knowledge base: ${out##*INFO:__main__:}"
  else
    note "The chatbot's knowledge base couldn't be loaded (the AI features may not answer):"
    note "  $(printf '%s' "$out" | tail -1)"
  fi
  enabled=$(docker compose exec -T postgres psql -U postgres -d wasla_ai -At \
    -c "select count(*) from wait_time_models where enabled" 2>/dev/null | tr -d '\r' || echo 0)
  if [ "${enabled:-0}" = 0 ]; then
    if out=$(docker compose exec -T ai python -m app.queue_time_estimator.train 2>&1); then
      note "${out##*INFO:__main__:}"
    else
      note "The wait-time model couldn't be trained; the simple estimate is used instead."
    fi
  else
    note "Wait-time model already trained."
  fi
fi

# ------------------------------------------------------------------ 6. the apps
step "Opening the staff website and the patient app"
note "Website: http://localhost:5173   (logins: README.md, password demo-password)"
case "$APP" in
  --ios) note "The patient app opens in the iPhone simulator when Expo is ready (the first time installs Expo Go there)." ;;
  --android) note "The patient app opens in the Android emulator when Expo is ready (the first time installs Expo Go there)." ;;
  --phone) note "Scan the QR code below with your phone (Expo Go app, same Wi-Fi)." ;;
  *) note "The patient app opens in your browser when Expo is ready." ;;
esac
(wait_for 300 curl -sf -o /dev/null http://localhost:5173/ && open_url http://localhost:5173/) &

exec ./dev.sh "$APP" ${CLOCK_ARGS[@]+"${CLOCK_ARGS[@]}"}
