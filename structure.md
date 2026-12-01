# Codebase structure

The architecture, the stack, and where everything lives. This layout is fixed: code goes where this file says, and nowhere else.

## Changing the structure
- **Don't create, rename, move or delete a directory without asking the user first.** This includes directories that scaffolding tools (Nest, Expo, Vite) would create.
- Every folder in the layout below already exists.
- No `.gitkeep` files. Folders are kept in git by their `README.md` (see "Folder READMEs" below).
- A folder that isn't listed here doesn't get created unless the user agrees. Then this file is updated in the same change.
- Scaffolding tools must not wipe or rearrange the existing folders. If a generator refuses to run in a non-empty folder, generate in a temporary folder and copy the files in.
- Prefer a file over a folder. A folder is only worth it when it will hold several files.

## Architecture

KAN-61 adds the approved `database/clinical/migrations/20261201132500_push_reminders/` (SQL + README), auth `test/push-device.e2e-spec.ts`, core `test/push-reminders.e2e-spec.ts` and patient `push.test.ts`. Provider unit coverage lives beside `expo-push.service.ts` in the existing notifications module.

```
patient-app / hospital-dashboard
        │ HTTPS
   gateway (Traefik) ── forward-auth on every request ──► auth service
        │
        ▼
   core service ──► ai service
        │
   Postgres (wasla_clinical: auth + core schemas · wasla_ai) · MinIO
```

- **Gateway:** Traefik. Routing, TLS, per-IP rate limits, body size limit, forward-auth. Configured with labels in `docker-compose.yml`; no folder, no code.
- **Auth service (the Auth Layer):** NestJS + TypeScript. Login, OTP (simulated SMS), sessions in Postgres (`auth` schema), the forward-auth check, per-user rate limits counted in Postgres.
- **Core service:** NestJS + TypeScript, modular monolith (six modules), Socket.IO for live updates (at `/socket.io` through the gateway, long-polling only so the session header is checked like any request; both apps use `socket.io-client`, KAN-27), transactional outbox in Postgres with a poller inside the core for async work. No Redis.
- **AI service:** Python FastAPI, Claude API for every answer. Google Gemini makes the admin chatbot's knowledge-base embeddings (stored with pgvector) and nothing else. Reachable only from the core, never from the internet. For testing without API credits, `LLM_PROVIDER=ollama` and `EMBEDDING_PROVIDER=ollama` switch both to free local models (Ollama on the host: `qwen3:8b` and `bge-m3`); nothing then leaves the computer.
- **Database:** PostgreSQL 16 + pgvector, Prisma. One clinical database with `auth` and `core` schemas, plus a separate `wasla_ai` database. Each service has its own DB user (see `schema.md`).
- **Optional standby (KAN-63):** `docker-compose.ha.yml`, `ha.sh` and `HA.md` define controlled local active/passive auth/core pairs and a physical PostgreSQL streaming standby. `ha-smoke.sh` tests isolated process failure/promotion. Private named-volume selections/fencing control a Traefik file-provider HTTP/TCP config; passive core workers are disabled. The normal stack stays single-node; multi-host HA and production TLS are separate deployment work.
- **Mobile app:** React Native + Expo (expo-router), i18next. `expo-file-system` and `expo-sharing` open and share released result files; `expo-notifications` supports optional native generic push (KAN-61). `react-native-web` lets it run in a browser (`expo start --web`).
- **Website:** React + Vite, MUI, TanStack Query, i18next.
- **Tooling:** Node 24 LTS (at least 24.18, pinned in `.nvmrc`), pnpm monorepo, Docker Compose, GitHub Actions. Prism 5.16 serves the mock API from `contracts/openapi.yaml` plus the drafts in `contracts/drafts/` (`pnpm mock`, through `contracts/mock.mjs`); it needs Node 24.18 or newer.
- **Lint and tests:**
  - auth, core and the dashboard: oxlint and Vitest. The dashboard also runs `axe-core` over every screen in its tests (KAN-31).
  - patient app: oxlint and Jest (jest-expo).
  - AI service: ruff and pytest.
  - Every JS/TS package has `lint` and `test` scripts. The root `pnpm lint` and `pnpm test` run them all.

The core and AI services trust the user ID and roles the gateway attaches, so they must only be reachable on the internal Docker network. The auth check covers "logged in, active, right role". The core still checks "is this record theirs".

## Layout

All folders below exist. Files marked **planned** don't exist yet; the card in brackets writes them.

```
/
├── CLAUDE.md                    how Claude works in this repo
├── AGENTS.md                    copy of CLAUDE.md for Codex project instructions
├── business.md                  business logic and rules
├── schema.md                    databases, schemas, tables
├── structure.md                 this file
├── PRODUCT.md                   who uses Wasla, what it must do, brand and design principles
├── SPRINT-1-TEST-PLAN.md        formal Sprint 1 test design (KAN-64)
├── SPRINT-1-TEST-REPORT.md      Sprint 1 acceptance evidence (KAN-64)
├── SPRINT-1-RETROSPECTIVE.md    Sprint 1 retrospective and risk update (KAN-65) (read before UI work)
├── changelog.md                 every change, newest at the top (format in CLAUDE.md)
├── prompt_log.md                every prompt, newest at the top (format in CLAUDE.md)
├── README.md                    how to run, test and mock the system
├── start.sh                     one command for anyone: checks the tools, completes .env, gets the local AI
│                                models, starts everything, loads demo data and AI data, opens both apps
│                                (patient app in the browser, iPhone simulator, Android emulator or phone)
├── dev.sh                       one command to run the backend (Docker), the website and the patient app; rebuilds a backend service when its code changes (docker compose watch); `--clock` runs everything at a chosen demo time (business.md, "Demo clock")
├── package.json                 pnpm workspace root: lint, test, build, mock, db:migrate, db:seed scripts
├── .nvmrc                       Node version for everyone and CI (24 LTS)
├── pnpm-workspace.yaml          which folders are JS/TS workspaces; which deps may run install scripts
├── pnpm-lock.yaml               exact JS dependency versions (generated by pnpm)
├── .gitignore
├── .gitattributes               merges both logs with "union" so parallel entries never conflict;
│                                keeps *.sh on LF line endings (they run in Linux containers)
├── .dockerignore                what Docker builds leave out (every image builds from the repo root)
├── docker-compose.yml           whole stack, incl. Traefik labels and networks; `develop.watch` rules for ./dev.sh
├── .env.example                 every env variable, with fake values
├── .github/workflows/           CI (location required by GitHub): ci.yml
│
├── contracts/                   the agreed API, read by every app + service
│   ├── openapi.yaml             every endpoint: request, response, errors, and the forward-auth contract
│   ├── mock.mjs                 `pnpm mock`: joins openapi.yaml and the drafts, then runs Prism on :4010
│   ├── drafts/                  endpoints a frontend is built against before they are agreed (none open now;
│   │                            the admin draft moved into openapi.yaml with KAN-36/39/62)
│   └── events.md                live-update messages and internal events (KAN-27)
│
├── database/                    everything about the database
│   ├── init.sh                  runs once on first Postgres start: databases,
│   │                            schemas, DB users; `--reset-clinical` recreates only an empty
│   │                            wasla_clinical (used by `./dev.sh --clock`)
│   ├── Dockerfile               image for the one-off `migrate` and `seed` services in docker-compose.yml
│   ├── ha-primary.sh, ha-replication.sh, ha-standby.sh   optional physical standby provisioning/fencing
│   ├── ha-state.sh, ha-gateway.sh, ha-core.sh           optional HA routing and worker selection
│   ├── clinical/                schema.prisma, prisma.config.ts, migrations/ and the demo
│   │                            data seed.mts for wasla_clinical (auth + core)
│   └── ai/                      schema + migrations for wasla_ai
│
├── apps/                        the frontends. They talk ONLY to the gateway
│   ├── patient-app/             Expo (expo-router)
│   │   ├── app/                 _layout.tsx + one file per screen (index.tsx redirects to (auth) or (tabs))
│   │   ├── app/(auth)/          screens before login: _layout.tsx, sign-up, verify-code, login
│   │   ├── app/(tabs)/          screens after login: _layout.tsx, book, visit (My Visit), results, assistant
│   │   │                        (AI placeholder), notifications (saved inbox, KAN-38), follow-ups
│   │   │                        (hidden route from booking, KAN-40); profile planned (KAN-29)
│   │   │                        dependents.tsx (hidden appointment-management route, KAN-53)
│   │   ├── components/          UI pieces several screens share: Dropdown, ScreenHeader, VisitSteps
│   │   ├── lib/                 api.ts, socket.ts, push.ts, api-types.ts: the ONLY backend calls
│   │   └── translations/        ar.json, en.json, i18n.ts
│   └── hospital-dashboard/      Vite + React, MUI, TanStack Query, i18next
│       └── src/                 App.tsx (routes), LoginPage, session, theme, time helpers
│           ├── pages/           one folder per role: receptionist/ physician/ lab/ admin/
│           │                    (receptionist: today, walk-ins and doctor schedules;
│           │                    physician: the day, the visit, follow-ups, referrals, documents and the to-do list;
│           │                    receptionist also: referrals to book, repeat visits and doctor away)
│           ├── components/      UI pieces several roles share: AppShell, DayBook, QueuePanel, StatusChip, NotAllowed
│           ├── lib/             api.ts, socket.ts, api-types.ts: the ONLY backend calls
│           └── translations/    ar.json, en.json, i18n.ts
│
└── services/                    the backend: each one runs as its own program, with its own Dockerfile
    ├── auth/                    the Auth Layer (NestJS)
    │   └── src/
    │       ├── authentication/  login, OTP + simulated SMS, sessions, logout,
    │       │                    recovery, lockout, rate limits
    │       │                    recovery.controller.ts, recovery.service.ts,
    │       │                    rate-limit.service.ts, dto/recovery.dto.ts (KAN-24)
    │       ├── authorization/   the check Traefik calls on every request (fails closed)
    │       └── identity/        registration, walk-in patients (receptionists), profiles,
    │                            staff accounts
    │                            profile.controller.ts, profile.service.ts,
    │                            patient.guard.ts, dto/profile.dto.ts (KAN-24)
    │                            dependents.controller.ts, dependents.service.ts (KAN-53)
    │                            push-device.controller.ts, push-device.service.ts (KAN-61)
    ├── core/                    the Core Backend (NestJS)
    │   └── src/
    │       ├── modules/         appointments/  queue-checkin/  clinical-care/
    │       │                    patient-journey/  notifications/  admin-reporting/
    │       │                    hospital-tools/ (role-scoped, read-only hospital data for the AI:
    │       │                    common doctor data, admin aggregates and authenticated patient-self
    │       │                    tools; the shared assistant, plus admin-only POST /mcp)
    │       │                    appointments: also schedule.controller.ts, schedule.service.ts,
    │       │                    slot-locks.ts (transactional slot locks, KAN-25),
    │       │                    appointment-changes.service.ts (patient cancel/reschedule, KAN-25),
    │       │                    dependent-appointments.controller.ts, dependent-access.ts (KAN-53),
    │       │                    schedule.views.ts (KAN-28) and follow-ups.controller.ts,
    │       │                    follow-ups.service.ts (KAN-43), with their dto/ files and tests;
    │       │                    bookWalkIn() for walk-ins (KAN-42); referrals.controller.ts,
    │       │                    referrals.service.ts and dto/referral.dto.ts with their test (KAN-58);
    │       │                    series.controller.ts, series.service.ts and dto/series.dto.ts with
    │       │                    their test (KAN-60); absences.controller.ts, absences.service.ts
    │       │                    and dto/absence.dto.ts with their test (KAN-54)
    │       │                    queue-checkin: the walk-in endpoint and its ticket (KAN-42)
    │       │                    notifications: notifications.module.ts (global), notifications.controller.ts,
    │       │                    notifications.service.ts (saved inbox, transactional alerts and Cairo reminders),
    │       │                    expo-push.service.ts, push-worker.ts (durable generic native push, KAN-61)
    │       │                    clinical-care: clinical.module.ts, clinical.controller.ts,
    │       │                    clinical.service.ts, clinical.dto.ts, clinical.views.ts,
    │       │                    result-upload.ts and their unit tests (KAN-10)
    │       │                    visit-notes.controller.ts, visit-notes.service.ts,
    │       │                    visit-notes.dto.ts, visit-notes.views.ts and
    │       │                    visit-notes.service.spec.ts (KAN-11)
    │       │                    doctor-todo.controller.ts, doctor-todo.service.ts and its
    │       │                    test (KAN-43); imports the appointments module for follow-ups
    │       │                    result-explanations.controller.ts, result-explanations.service.ts,
    │       │                    result-explanations.dto.ts, result-explanations.views.ts and
    │       │                    result-explanations.service.spec.ts (KAN-51)
    │       │                    documents.controller.ts, documents.service.ts, documents.dto.ts,
    │       │                    documents.views.ts and documents.service.spec.ts (KAN-57)
    │       │                    approvals.controller.ts, approvals.service.ts, approvals.dto.ts and
    │       │                    approvals.service.spec.ts (KAN-59); exported for the admin module
    │       │                    admin-reporting: admin.controller.ts (all /admin/*, ADMIN only),
    │       │                    hospital-setup, statistics and audit-log services,
    │       │                    audit-actions.ts (stored action names → screen actions)
    │       │                    (KAN-36, KAN-39, KAN-62), chatbot.service.ts (the admin
    │       │                    chatbot, through the shared AI client) (KAN-22),
    │       │                    knowledge-base controller and service (admins edit, doctors review)
    │       ├── realtime/        Socket.IO; only listens to events: realtime.service.ts (the server,
    │       │                    rooms), audience.ts (who hears what) (KAN-27)
    │       ├── events/          outbox.ts (publishEvent), outbox.poller.ts, events.module.ts (KAN-27)
    │       ├── shared/          code several modules use (database client, roles and
    │       │                    caller, audit, error format, clinic view, file storage,
    │       │                    validators (the Cairo-day check),
    │       │                    AI client),
    │       │                    as files, not sub-folders
    │       │                    record-access.service.ts: clinical ownership + audit;
    │       │                    file-storage.service.ts: private MinIO result files;
    │       │                    ai-client.service.ts: the only caller of the AI service
    │       └── generated/       Prisma client for the core, generated by `pnpm install`;
    │                            gitignored, never edited
    └── ai/                      the AI subsystem (Python FastAPI, managed with uv)
        ├── app/
        │   ├── admin_chatbot/           also holds the knowledge-base source files (CSV + JSON)
        │   ├── patient_assistant/       symptom checker
        │   ├── result_explanation/
        │   ├── queue_time_estimator/
        │   ├── llm.py                   Claude client, shared by every feature (KAN-22)
        │   ├── privacy.py               strips names and IDs before
        │   │                            anything reaches the LLM (KAN-22)
        │   └── main.py                  FastAPI app
        ├── tests/
        ├── pyproject.toml               dependencies, ruff and pytest settings
        └── uv.lock                      exact Python dependency versions (generated by uv)
```

MinIO (result files) and monitoring (Uptime Kuma) have no folder: they are entries in `docker-compose.yml`.

## Running it (docker-compose.yml)
- **Ports:** only the gateway publishes one (`GATEWAY_PORT`, default 8080), plus Uptime Kuma on `127.0.0.1:KUMA_PORT`. Nothing else is reachable from outside Docker.
- **Networks:**
  - `edge`: the gateway, auth and core.
  - `data`: auth, core, Postgres and MinIO. No internet.
  - `ai`: core, the AI service and Postgres (for `wasla_ai`). No internet. Auth can't reach the AI service.
  - `egress`: outbound internet for the AI service (Claude API, Gemini embeddings) and Uptime Kuma (alerts).
- **Gateway routes:**
  - `/auth` and `/auth/*` go to the auth service, with no auth check, so login works without a session.
  - Everything else goes to the core, after the `auth-check` forward-auth to `auth:3000/auth/check`.
- **Middlewares on every route:** `cors` (first; answers browser preflights and allows only the origins in `CORS_ORIGINS`, by default the patient app on Expo web at localhost:8081/8082), `strip-identity` (drops any `X-User-*` header the client sends), `rate-limit` (per IP) and `body-limit` (11 MB).
- **Startup order:** the core doesn't wait for the AI service, because it has to work without it. `minio-init` creates the private results bucket once and exits.
- **Images:** each image builds from the repo root with the service's own `Dockerfile`, so the auth and core images can use the pnpm workspace lockfile.

**Demo clock (business.md):** one file per program replaces the global `Date` with one moved by `DEMO_CLOCK_OFFSET_MS` (set in `.env` by `./dev.sh --clock`), imported first in each entry point: `services/core/src/shared/demo-clock.ts` (with its spec), `services/auth/src/demo-clock.ts`, `apps/hospital-dashboard/src/demo-clock.ts` (`VITE_DEMO_CLOCK_OFFSET_MS`) and `apps/patient-app/lib/demo-clock.ts` (`EXPO_PUBLIC_DEMO_CLOCK_OFFSET_MS`). The services can't share code, so the small function is repeated. The seed applies the same offset in `seed.mts`.

## Folder READMEs
Each folder we write code in has a `README.md` that says what the folder is for, its rules, and what each file in it does.

- **Which folders have one:** every lowest-level folder in the layout above, plus `database/` and the root of each app and service (`apps/patient-app`, `apps/hospital-dashboard`, `services/auth`, `services/core`, `services/ai`). Pure grouping folders (`apps/`, `services/`, `src/`, `modules/`, `pages/`, `app/`, `.github/`) don't need one: this file explains them.
- **What a README covers:** its own folder, plus any sub-folder without its own README. For example, `services/core/README.md` also lists `main.ts` and `app.module.ts` in `services/core/src/`.
- **What it doesn't cover:** framework-generated folders (`node_modules/`, `dist/`, `test/`, `assets/`, `public/`, `migrations/`) get one line in their parent's README, not their own.
- **Format:**

```
# <Folder name>

<What the folder is for, in one or two sentences.>

**Rule:** <only if the folder has one, e.g. "the only files that call the backend">

## Files

- `file-name.ts`: what it does, in one line.
```

## Inside each app and service: framework defaults
Only the folders above are ours. Everything else follows the framework's standard layout, as its generator creates it: Nest CLI for `auth` and `core`, Expo for the patient app, Vite for the dashboard, FastAPI conventions for `ai`.
- **Inside a NestJS module or area folder:** the Nest defaults (`*.module.ts`, `*.controller.ts`, `*.service.ts`, `dto/`). Unit tests sit next to the code as `*.spec.ts`; end-to-end tests go in the service's `test/` folder.
- **Authorization regression tests (KAN-23):** `services/auth/test/access.e2e-spec.ts` and `services/core/test/access.e2e-spec.ts` compare registered HTTP endpoints with `contracts/openapi.yaml` and test every role's access. They run in the existing e2e commands without a database; feature ownership and privacy remain covered by the real-database suites. Both services use the `yaml` development dependency to read the contract.
- **Account recovery (KAN-24):** auth owns all recovery/profile routes. `services/auth/test/recovery.e2e-spec.ts` runs their database/concurrency/privacy checks. The approved `database/clinical/migrations/20261201030000_account_recovery/` migration adds private auth data; migrations remain covered by `database/clinical/README.md`. Patient screens are a separate card (KAN-29); both apps' API types are generated from the updated contract.
- **Scheduling regressions (KAN-25):** `services/core/test/scheduling.e2e-spec.ts` exercises staff schedules, patient cancellation/rescheduling, ownership, follow-up links, retries, audit/event rollback and concurrent booking/staff/check-in changes against the clinical database. Slot holders and mutations share the appointments module's `slot-locks.ts`. Check-in also requires the originally read slot ID so a concurrent reschedule cannot bypass the clinic/day checks. No database schema change is needed.
- **Walk-in regressions (KAN-37):** `services/auth/test/walk-in.e2e-spec.ts` covers desk registration, session/phone boundaries, concurrent reuse, atomic auditing and later app sign-up retaining visits. `services/core/test/walk-in.e2e-spec.ts` covers immediate check-in, ticket ordering, clinic/patient/slot boundaries, follow-ups and audit/event rollback. Both use the existing services, response shapes and clinical schema.
- **Saved notifications (KAN-38):** `services/core/test/notifications.e2e-spec.ts` covers the private paginated inbox, first-read timestamps, business triggers, queue threshold/deduplication, rollback, live audiences and grants. The notifications public service writes inside the originating transaction; outbox events only refresh open inboxes. `database/clinical/migrations/20261201093800_notifications/` creates the inbox. The patient app's `app/(tabs)/notifications.tsx` adds the Inbox tab; its tests live in `app.test.tsx`.
- **Follow-ups (KAN-40):** `services/core/test/follow-ups.e2e-spec.ts` covers private patient lists, doctor requests/to-do ownership, input/state boundaries, concurrency, oldest linking, cancellation/no-show restoration and audit rollback. The existing appointments public service now serves `GET /me/follow-ups` and serializes requests/claims per patient and doctor. `apps/patient-app/app/(tabs)/follow-ups.tsx` is a hidden route opened from booking; the booking form preselects its doctor/department on focus. No schema or directory changes are needed.
- **Managed dependents (KAN-53):** `database/clinical/migrations/20261201125400_dependents/` adds managed-only accounts and single-caregiver links. Auth owns creation/session checks; core reads immutable links for appointment-only delegation. `services/auth/test/dependents.e2e-spec.ts` and `services/core/test/dependents.e2e-spec.ts` test session/grant/ownership/privacy/transaction boundaries. The patient app's hidden `dependents.tsx` route manages profiles and appointments, with booking-target tests in `app.test.tsx`.
- **Frontends:** shared UI pieces go in `components/` (the dashboard has one, added in KAN-17; the patient app has one since its UI was simplified on 2026-11-07). Tests sit next to the code as `*.test.tsx`. The exception is the patient app's `app/` folder: expo-router turns every file there into a screen, so screen tests go in the patient app's root folder instead (for example `app.test.tsx`).
- **AI service:** tests go in `services/ai/tests/`.

## Naming
- Folders: lowercase with dashes (`queue-checkin`). Python folders and files use underscores (`admin_chatbot`).
- TypeScript files: Nest naming (`appointments.service.ts`). React components: PascalCase (`BookingCard.tsx`).

## Rules for where code goes
- Frontends call the backend **only** through their `lib/` files, always via the gateway.
- Core modules use each other only through their public service (IAppointments, IQueue, IClinical, IJourney, INotifications, IAdmin). Never import another module's internals.
- `realtime/` reacts to events. Modules publish events through `events/`; they never call `realtime/` directly.
- Only `services/auth` reads password hashes, sessions or OTP codes.
- Code the auth service's areas share (database client, audit writer, error format) sits at the root of `services/auth/src/`, next to `main.ts`.
- Only `services/ai` talks to the LLM, and only the AI client in `core/src/shared/` talks to `services/ai`.
- `contracts/openapi.yaml` is the source of truth for the API. Each frontend generates its `lib/api-types.ts` from it; CI fails if they're out of date.
- A draft in `contracts/drafts/` is not agreed yet: only a frontend builds against it (a frontend generates its own types file from the draft). A backend card that implements a draft endpoint first moves it into `openapi.yaml` and deletes it from the draft.
- One Prisma schema (`database/clinical/schema.prisma`) covers both clinical schemas. Each service connects with its own DB user, so access is limited by the database, not by convention. See `schema.md`.
- Each service that uses the clinical database gets its own generator in `schema.prisma`, writing to its own `src/generated/`. Services import the client from there, never from `@prisma/client` directly.
- Migrations run only as `wasla_migrator`: the `migrate` service on `docker compose up`, or `pnpm db:migrate` by hand. Services never migrate.
- Every core route that serves a feature has `@Roles(...)` (the `x-roles` in the contract). The role guard turns the gateway's `X-User-*` headers into the caller; the service method still checks that the record is the caller's.

## How the design maps to the code (prototype deployment profile)

The Milestone 1 design is a logical view. Risk TR-1 says to keep the logical architecture, merge components where that's cheaper for the prototype, and state what differs. This is that statement.

| Design component | In the prototype | Differs from the design? |
|---|---|---|
| Patients App | `apps/patient-app` | No |
| Hospital Dashboard | `apps/hospital-dashboard` | No. The approval reviewer is an admin, on the admin screens' Approvals section (KAN-59), not a separate role |
| API Gateway + Rate Limiter + Request Validator | Traefik, configured in `docker-compose.yml`. Per-user/OTP limits in `services/auth/src/authentication`; schema validation in each service | Single copy instead of two |
| Auth Layer | `services/auth`, forward-auth from Traefik on every request, fails closed | Optional active/passive pair in the KAN-63 local HA profile |
| Core Backend (6 modules) | `services/core/src/modules` | Single copy instead of two |
| Realtime Hub | `services/core/src/realtime` (same process) | Yes: inside the core, as TR-1 allows. Still event-driven |
| Message Queue + outbox | `core.outbox_events` table + a poller in `services/core/src/events` | Yes: a Postgres outbox polled inside the core instead of a separate broker, as TR-1 allows |
| Notification Worker + push provider | Core notifications module: durable jobs, Expo Push tickets/receipts and Cairo reminder scheduler (KAN-61) | Opt-in native builds; credentials required; PUSH_ENABLED defaults false |
| AI subsystem | `services/ai` | No |
| Clinical Database | Postgres `wasla_clinical`, `auth` + `core` schemas | Optional physical streaming standby with fenced manual promotion (KAN-63); reports run on the writer |
| AI Data Store | Postgres `wasla_ai` (same server, separate database and user) | Same server as the clinical database |
| Redis Cache | Not built | Yes: no cache. Sessions, OTP codes and rate-limit counts are in Postgres |
| Private File Storage | MinIO private bucket. The image is `pgsty/minio`, a community build, because MinIO stopped publishing free images in 2025 | No |
| SMS / OTP providers A + B | Simulated provider in `services/auth/src/authentication` | Simulated, no failover (TR-5) |
| Secrets Manager / KMS | `.env` written by CI from GitHub secrets | Simplified |
| Monitoring & Alerting | Uptime Kuma container in `docker-compose.yml` + Discord alerts | Simplified |
