# Wasla

Hospital visit app: a patient mobile app, a staff website and the backend behind them. How the repo works: `CLAUDE.md` (Claude) and `AGENTS.md` (Codex). Layout and stack: `structure.md`.

## What you need

- Node 24.18+ (`nvm use` reads `.nvmrc`), with pnpm (`corepack enable` sets up the version in `package.json`)
- Docker Desktop (or Docker Engine with Compose)
- uv (Python), only if you work on the AI service
- Ollama (https://ollama.com), only for the AI features (free local models)

## Start here: one command for everything

```sh
./start.sh            # macOS, Linux, or Git Bash on Windows: the patient app in the browser
./start.sh --ios      # the patient app in the iPhone simulator (macOS with Xcode)
./start.sh --android  # the patient app in the Android emulator (Android Studio + a virtual device)
./start.sh --phone    # the patient app on your own phone (Expo Go, scan the QR code)
```

It checks Docker, Node and pnpm (and starts Docker if it isn't running), creates or completes `.env`, gets the free local AI models through Ollama (a few GB the first time), builds and starts the backend, loads the demo hospital, the chatbot's knowledge base and the wait-time model, then opens the staff website and the patient app in your browser. Run it again any time: every step is skipped when it's already done. `./start.sh --no-ai` skips the AI models (the AI features then say they're unavailable; everything else works). If the build says Docker was refused a download, run `docker logout ghcr.io` (an expired saved login) and start again.

## Run parts with dev.sh

```sh
./dev.sh          # backend in Docker (+ demo data on an empty database), staff website, patient app (Expo)
./dev.sh --web    # same, but the patient app opens in the browser
./dev.sh --mock   # no Docker: both frontends use the mock API
./dev.sh --phone  # the patient app on your own phone (see below)
./dev.sh --ios    # the patient app in the iPhone simulator
./dev.sh --android  # the patient app in the Android emulator
./dev.sh --no-watch # don't rebuild the backend when its code changes
./dev.sh --clock "2026-12-02 10:00"  # demo clock: everything runs at that Cairo time (also ./start.sh --clock)
./dev.sh --clock now                 # back to the real time
```

**Recording a demo at a set time:** `--clock "YYYY-MM-DD HH:MM"` (Cairo time) makes the backend, the website and the patient app all act as if it were that time, ticking on from it, so check-in, the queue, free slots and the red "now" line fit the story. It wipes the local clinical database and loads the demo hospital again around that time (about 15 seconds), so log in again afterwards. It stays on (saved in `.env`) until `--clock now`. Stop any other `./dev.sh` first: its backend watcher would rebuild core or auth without the clock. The iPhone simulator's status bar still shows the real time; for the video, `xcrun simctl status_bar booted override --time "2026-12-02T10:00:00.000+02:00"` sets it (a full ISO date and time; it stays frozen) (and `... clear` resets it).

The website is on http://localhost:5173. The frontends call the gateway on the `GATEWAY_PORT` from `.env` (change it if another program uses 8080). Ctrl+C stops the website, the app and the backend watcher; the Docker stack keeps running (`docker compose down` stops it). On Windows, run it from Git Bash.

**Changes show up by themselves.** The website and the patient app (in the browser) reload when you save. Saving a file in `services/ai/app`, `services/core/src` or `services/auth/src` rebuilds and restarts only that service (`docker compose watch`, rules in the `develop.watch` blocks of `docker-compose.yml`): the AI service (chatbot, symptom checker) takes a few seconds, core and auth up to about a minute. The terminal shows `[backend] Rebuilding ...` and `... Started`. `./start.sh` runs this too. Changes to the chatbot's *knowledge base* need no restart: edit it as an admin on the website.

**The patient app on a phone:** install Expo Go from the App Store or Play Store, put the phone on the same Wi-Fi as the computer, run `./dev.sh --phone` and scan the QR code (iPhone: with the Camera app). Expo Go only opens a signed project: everyone needs a free Expo account and must be a member of the `nours_swe-team` organization on expo.dev (ask its owner for an invite). Sign in to Expo Go with that account, and on the computer running the script run `cd apps/patient-app && npx expo login` once. Several phones can scan the same QR code. On a phone the app swaps `localhost` for the computer's address it was loaded from, so it keeps working when the computer changes networks (restart the script after a network change so the QR code is new). If the QR code shows the wrong address, run `LAN_IP=192.168.x.x ./dev.sh --phone`. Windows must allow Node and Docker through the firewall on that network.

## Live hospital data over MCP

The admin-safe live-data tools (doctor directory and duty, schedules, next free times, doctors away, waiting counts, clinic locations and aggregate patient-profile counts; read-only, no patient-level data) are also an MCP server at `http://localhost:8080/mcp`. Patient-self assistant tools are never exposed over MCP. Get an admin session token, then add it to an MCP client:

```sh
TOKEN=$(curl -s -X POST localhost:8080/auth/staff/login -H 'content-type: application/json' \
  -d '{"email":"admin@wasla.test","password":"demo-password"}' | python3 -c 'import sys,json;print(json.load(sys.stdin)["token"])')
claude mcp add --transport http wasla http://localhost:8080/mcp --header "Authorization: Bearer $TOKEN"   # Claude Code
```

Claude Desktop: add a server that runs `npx -y mcp-remote http://localhost:8080/mcp --header "Authorization:Bearer <token>"`. The token ends with the session (log in again when it expires).

## Run the whole system

```sh
cp .env.example .env          # fake values; fine for your own machine
docker compose up --build
```

- **Gateway:** http://localhost:8080. `/auth/*` goes to the auth service, everything else to the core.
- **Uptime Kuma:** http://localhost:3001 (set up the monitors there).

`database/init.sh` only runs on an empty database. The `migrate` service then applies the migrations before auth and core start. To start over, run `docker compose down -v`.

## AI features with free local models

Until there are API credits, `.env.example` points the AI service at local models through
[Ollama](https://ollama.com). Install it, then:

```sh
ollama pull qwen3:8b     # answers (chatbot, symptom checker, explanations)
ollama pull bge-m3       # knowledge-base search, English and Arabic
docker compose exec ai python -m app.admin_chatbot.sync_knowledge_base   # once the stack is up
```

With real keys, set `LLM_PROVIDER=anthropic` and `EMBEDDING_PROVIDER=gemini` in `.env` and sync again.
Details in `services/ai/README.md`.
## Optional controlled standby (KAN-63)

`bash ha.sh up` runs a separate local active/passive auth/core pair with a PostgreSQL streaming standby. See [HA.md](HA.md) for credentials, status, manual server/database switching, required primary fencing and recovery. `bash ha-smoke.sh` verifies crash/promotion with fake data in an isolated project and cleans it up. The profile proves local process failover; host failures require separate hosts and storage. Replication is asynchronous.

## Optional phone push and reminders (KAN-61)

Link `apps/patient-app` to your Expo/EAS project and configure Android FCM v1 / iOS APNs credentials following [Expo's setup guide](https://docs.expo.dev/push-notifications/push-notifications-setup/). Build the native app with its project ID in `extra.eas.projectId` or `EXPO_PUBLIC_EAS_PROJECT_ID`; Expo Go and web use the saved inbox only. Set `PUSH_ENABLED=true` in the backend environment and recreate core. If enhanced push security is enabled in Expo, supply `EXPO_ACCESS_TOKEN` only to core. Nothing sends while the flag is false.

Patients explicitly enable phone alerts in Inbox after granting OS permission. Public messages say only that Wasla has an update, then open the authenticated inbox. Device registrations end with that login; sign in and opt in again after expiry/logout. Reminders are generated at 09:00 Cairo on the previous calendar day, with late-booking catch-up. Delivery retries and receipts follow [Expo's delivery guidance](https://docs.expo.dev/push-notifications/sending-notifications/); provider acceptance cannot guarantee device display. Tests use synthetic tokens and mocks; real device delivery requires operator credentials and a native build.

## Demo data

```sh
docker compose run --build --rm seed                                     # a whole fake hospital, thousands of rows (below)
docker compose run --build --rm seed --past-visits 30000 --patients 5000 # even more (also --past-days, --future-days)
```

By default: 12 clinical departments with morning (9–14) and evening (16–21) clinics, lab and radiology, 40 doctors and 20 other staff, 2,000 patients and ~190 managed dependents, 180 days of past visits (15,000, with realistic waits), today's live queue (people waiting and with the doctor right now), 21 working days of future slots (~4,000 bookings, some blocked or in a doctor's absence), ~3,000 lab and radiology tests in every state with PDF results in MinIO and AI/doctor explanations, visit notes (some edited), follow-ups, referrals in every state, service approvals, documents, repeat series, notifications and a month of audit log. It takes a few seconds. It only fills an empty database (start over with `docker compose down -v`). Every name, number and email is made up. Demo logins, all with the password `demo-password`. Staff log in to the website with an email; the patient logs in to the app with a phone number:

| Role | Login |
|---|---|
| Admin | admin@wasla.test |
| Receptionist (Internal Medicine clinics) | receptionist@wasla.test |
| Doctor (Internal Medicine Clinic 1) | doctor@wasla.test |
| Lab | lab@wasla.test |
| Radiology | radiology@wasla.test |
| Patient (app) | +201000000006 |

A database seeded before staff email logins existed has placeholder staff emails after its next migration. Start over with `docker compose down -v` and seed again to get the logins above.

## Work on one part

```sh
pnpm install
pnpm --filter @wasla/hospital-dashboard dev   # staff website
pnpm --filter @wasla/patient-app start        # patient app (Expo)
pnpm --filter @wasla/auth start:dev           # auth service
pnpm --filter @wasla/core start:dev           # core service
cd services/ai && uv sync && uv run uvicorn app.main:app --reload   # AI service
```

## Mock API

```sh
pnpm mock    # fake API from contracts/openapi.yaml + contracts/drafts/ on http://localhost:4010
```

## Lint and test (what CI runs)

```sh
pnpm lint && pnpm test && pnpm test:e2e && pnpm build
# core tests against a real database: see services/core/README.md
cd services/ai && uv run ruff check . && uv run pytest
```
