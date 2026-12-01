# Core service (the Core Backend)

KAN-61 adds the durable Expo push worker and Cairo reminder scheduler inside the existing notifications module; see its README. `test/push-reminders.e2e-spec.ts` uses the existing real-database setup and a mocked provider. No real push is sent by the suite.

The NestJS core backend: the six business modules, live updates and events, in one app. This README also covers the service's own files here and in `src/`.

**Rule:** Only reachable inside the Docker network, through the gateway's auth check. Still checks that every record belongs to the requesting user.

## Files

- `package.json`: dependencies and scripts (`start:dev`, `build`, `lint`, `test`, `test:e2e`). `postinstall` generates the Prisma client into `src/generated/` (gitignored).
- `Dockerfile`: the service image. Builds from the repo root; copies `schema.prisma` in so install can generate the client.
- `nest-cli.json`, `tsconfig.json`, `tsconfig.build.json`: Nest and TypeScript settings.
- `vitest.config.ts`, `vitest.config.e2e.ts`, `vitest.config.integration.ts`: unit tests (`src/**/*.spec.ts`), end-to-end tests (`test/*.e2e-spec.ts`) and the Core-to-AI chatbot test (`src/modules/admin-reporting/*.cross.integration.spec.ts`, left out of the unit run).
- `.oxlintrc.json`, `.prettierrc`: lint and formatting rules. Lint skips `src/generated/`.
- `src/main.ts`: starts the service on `PORT` (3000).
- `src/app.module.ts`: the root module: the shared module, events and realtime (KAN-27), the feature modules, health.
- `src/modules/hospital-tools/`: live read-only hospital data for the AI (doctors on duty, schedules, free times, absences, queues, locations), the assistant that lets the chatbot and the patient assistant use it, and the same tools over MCP (`POST /mcp`, admins).
- `src/modules/notifications/`: KAN-38 saved patient inbox and the public transactional notification service used by booking, schedules, queue changes and released results.
- `src/health.controller.ts`: `GET /health`, for Docker and Uptime Kuma. Test: `health.controller.spec.ts`.
- Run the Core-to-AI chatbot contract test with `pnpm --filter @wasla/core test:integration`
  after `uv sync --locked` in `services/ai`. It starts a local FastAPI fixture with
  test-only retrieval, Gemini, and Claude mocks; it does not call external providers.
- `test/app.e2e-spec.ts`: end-to-end test for the health endpoint.
- `test/permissions.e2e-spec.ts`: role-based permission matrix (KAN-34) covering every registered core route (except `GET /health`) across unauthenticated callers (401) and all five roles (`PATIENT`, `RECEPTIONIST`, `DOCTOR`, `LAB`, `ADMIN`; 403 + `access.forbidden` audit for disallowed roles). Runs in CI without requiring a database.
- `test/security.e2e-spec.ts`: behavioral security tests (KAN-35) probing identity-header tampering, privilege escalation, SQLi/path-traversal UUID params, mass-assignment/oversized payloads, medical-record isolation for non-clinical roles, and redacted HTTP/log output under unexpected failures. Runs in CI without requiring a database.
- `test/access.e2e-spec.ts`: KAN-23 authorization matrix for every core HTTP endpoint and every role, driven by the OpenAPI contract. Checks registered route coverage, method/class role metadata, invalid identity headers, denied-access auditing and audit failure behavior. Runs without a database; an interceptor stops authorized calls before feature execution. The database suites below verify record ownership and response privacy.
- `test/booking.e2e-spec.ts`: booking against a real, migrated database (simultaneous bookings, record ownership, audit log, DB grants). Skipped unless `DATABASE_URL` (as `wasla_core`) and `SEED_DATABASE_URL` (as `wasla_migrator`) are set; use a throwaway database. CI's `database` job runs it; to run it yourself, follow that job's steps in `.github/workflows/ci.yml`.
- Its audit protection checks exercise UPDATE, DELETE and TRUNCATE as both the runtime user and table owner. Every attempt runs in a transaction that rolls back even if the protection is broken.
- `test/scheduling.e2e-spec.ts`: KAN-25 staff schedules and patient cancellation/rescheduling against the same real database: week creation, overlapping schedules, block/unblock, patient-visible reasons, ownership and input boundaries, late BOOKED visits, state transitions, retries, follow-up links, cross-clinic moves, concurrent normal/walk-in bookings and staff changes, stale check-in rejection, and audit/event rollback. No MinIO dependency; included in the existing e2e command.
- `test/referral-patient-cancel.e2e-spec.ts`: a visit booked for a referral (KAN-58) and cancelled by the patient (KAN-25) against a real database: the referral shows `PATIENT_CANCELLED` to reception, can be booked again, can be cancelled by its doctor only then, and the patient's inbox (KAN-38) gets each booking and the cancellation.
- `test/hospital-tools.e2e-spec.ts`: the live hospital-data tools against a real database (on duty, schedule, free times, away without the reason, queue counts; no patient data in any result; bad input) and the MCP endpoint (handshake, list, call, admins only).
- `test/walk-in.e2e-spec.ts`: KAN-37 assisted booking against the same real database: immediate check-in of unverified patients, complete ticket data, doctor/clinic queue boundaries, simultaneous check-in tie-breaking, moved-up patients, unavailable slots, invalid patients, clinic ownership, competing desk bookings, follow-up linking, and rollback of booking/check-in/audit/events together. Included in the existing e2e command; no MinIO dependency.
- `test/notifications.e2e-spec.ts`: KAN-38 notification triggers, threshold/priority/deduplication, owner-only inbox and pagination, concurrent mark-read, atomic rollback, private live audiences and database grants. Uses the migrated database; no MinIO dependency. The access matrix automatically covers both inbox routes.
- `test/follow-ups.e2e-spec.ts`: KAN-40 doctor request/state/input/owner checks, private patient pending lists, unavailable booking defaults, simultaneous requests/bookings, oldest linking, cancellation/no-show restoration, audit/event rollback and the doctor's results/notes/follow-up to-do list. Uses the migrated database and synthetic data; included in the normal e2e command.
- `test/dependents.e2e-spec.ts`: KAN-53 profile ownership, caregiver audit identity, ordinary booking retries/races/state transitions, sibling/self boundary checks, clinical-read denials, per-profile follow-up linking and audit rollback. Both delegated and ordinary routes remain in the contract-driven role matrix.
- `test/queue.e2e-spec.ts`: check-in and the queue against a real, migrated database (simultaneous check-ins and call-next presses, each doctor's own line, record ownership, audit log). Same setup and skip rule as the booking test.
- `test/journey.e2e-spec.ts`: patient journey against a real, migrated database (`BOOKED` → `CHECKED_IN` → `WITH_DOCTOR` → `TEST_ORDERED` → `RESULT_READY` → `DONE`, bilingual stage rows in `core.journey_stages`, location resolution, record ownership, audit log). Same setup and skip rule as the booking test.
- `test/clinical.e2e-spec.ts`: the test/result workflow against real Postgres and private MinIO: role/clinic/record boundaries, file validation including exactly 10 MB, replacement, concurrent start/release/upload, patient visibility and audit logging. Requires the same two database URLs plus `MINIO_ENDPOINT`, `MINIO_ACCESS_KEY`, `MINIO_SECRET_KEY` and `MINIO_RESULTS_BUCKET`. Creates a private test bucket if absent and removes its test objects afterward. CI's `database` job runs it with synthetic data.
- `test/visit-notes.e2e-spec.ts`: visit notes against a real database: preserved snapshots, concurrent/stale edits, exact text-length boundaries, role/record access, summaries after completion, audit rollback and error redaction. Requires the same two database URLs as the booking test; no MinIO dependency. Included automatically in CI's core database tests.
- `src/generated/`: the Prisma client, generated on install. Never edit it.
