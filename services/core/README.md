# Core service (the Core Backend)

The NestJS core backend: the six business modules, live updates and events, in one app. This README also covers the service's own files here and in `src/`.

**Rule:** Only reachable inside the Docker network, through the gateway's auth check. Still checks that every record belongs to the requesting user.

## Files

- `package.json`: dependencies and scripts (`start:dev`, `build`, `lint`, `test`, `test:e2e`). `postinstall` generates the Prisma client into `src/generated/` (gitignored).
- `Dockerfile`: the service image. Builds from the repo root; copies `schema.prisma` in so install can generate the client.
- `nest-cli.json`, `tsconfig.json`, `tsconfig.build.json`: Nest and TypeScript settings.
- `vitest.config.ts`, `vitest.config.e2e.ts`: unit tests (`src/**/*.spec.ts`) and end-to-end tests (`test/*.e2e-spec.ts`).
- `.oxlintrc.json`, `.prettierrc`: lint and formatting rules. Lint skips `src/generated/`.
- `src/main.ts`: starts the service on `PORT` (3000).
- `src/app.module.ts`: the root module: the shared module, events and realtime (KAN-27), the feature modules, health.
- `src/health.controller.ts`: `GET /health`, for Docker and Uptime Kuma. Test: `health.controller.spec.ts`.
- `src/modules/admin-chatbot/`: `POST /admin/chatbot/messages`, restricted to `ADMIN`;
  forwards questions to the internal AI service with a bounded timeout and returns
  `AI_UNAVAILABLE` if that service fails. Unit/controller tests cover forwarding,
  validation, and role authorization.
- Run the Core-to-AI chatbot contract test with `pnpm --filter @wasla/core test:integration`
  after `uv sync --locked` in `services/ai`. It starts a local FastAPI fixture with
  test-only retrieval, Gemini, and Claude mocks; it does not call external providers.
- `test/app.e2e-spec.ts`: end-to-end test for the health endpoint.
- `test/permissions.e2e-spec.ts`: role-based permission matrix (KAN-34) covering every registered core route (except `GET /health`) across unauthenticated callers (401) and all five roles (`PATIENT`, `RECEPTIONIST`, `DOCTOR`, `LAB`, `ADMIN`; 403 + `access.forbidden` audit for disallowed roles). Runs in CI without requiring a database.
- `test/security.e2e-spec.ts`: behavioral security tests (KAN-35) probing identity-header tampering, privilege escalation, SQLi/path-traversal UUID params, mass-assignment/oversized payloads, medical-record isolation for non-clinical roles, and redacted HTTP/log output under unexpected failures. Runs in CI without requiring a database.
- `test/booking.e2e-spec.ts`: booking against a real, migrated database (simultaneous bookings, record ownership, audit log, DB grants). Skipped unless `DATABASE_URL` (as `wasla_core`) and `SEED_DATABASE_URL` (as `wasla_migrator`) are set; use a throwaway database. CI's `database` job runs it; to run it yourself, follow that job's steps in `.github/workflows/ci.yml`.
- `test/queue.e2e-spec.ts`: check-in and the queue against a real, migrated database (simultaneous check-ins and call-next presses, each doctor's own line, record ownership, audit log). Same setup and skip rule as the booking test.
- `test/journey.e2e-spec.ts`: patient journey against a real, migrated database (`BOOKED` → `CHECKED_IN` → `WITH_DOCTOR` → `TEST_ORDERED` → `RESULT_READY` → `DONE`, bilingual stage rows in `core.journey_stages`, location resolution, record ownership, audit log). Same setup and skip rule as the booking test.
- `test/clinical.e2e-spec.ts`: the test/result workflow against real Postgres and private MinIO: role/clinic/record boundaries, file validation including exactly 10 MB, replacement, concurrent start/release/upload, patient visibility and audit logging. Requires the same two database URLs plus `MINIO_ENDPOINT`, `MINIO_ACCESS_KEY`, `MINIO_SECRET_KEY` and `MINIO_RESULTS_BUCKET`. Creates a private test bucket if absent and removes its test objects afterward. CI's `database` job runs it with synthetic data.
- `test/visit-notes.e2e-spec.ts`: visit notes against a real database: preserved snapshots, concurrent/stale edits, exact text-length boundaries, role/record access, summaries after completion, audit rollback and error redaction. Requires the same two database URLs as the booking test; no MinIO dependency. Included automatically in CI's core database tests.
- `src/generated/`: the Prisma client, generated on install. Never edit it.
