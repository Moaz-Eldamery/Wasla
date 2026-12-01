# Auth service (the Auth Layer)

KAN-61 adds `test/push-device.e2e-spec.ts`: real-session opt-in/out, shared-device owner replacement, logout/all-session revocation triggers, validation, audit rollback, private responses and database grants. Uses the same synthetic migrated database as the other suites.

Its own NestJS service: login, sessions and the check the gateway runs before every protected request. This README also covers the service's own files here and in `src/`.

**Rule:** The only service that reads password hashes, sessions or OTP codes. Every route lives under `/auth`, because the gateway passes `/auth/*` through unchanged.

## Files

- `package.json`: dependencies and scripts (`start:dev`, `build`, `lint`, `test`, `test:e2e`). `postinstall` generates the Prisma client into `src/generated/` (gitignored).
- `Dockerfile`: the service image. Builds from the repo root; copies `schema.prisma` in so install can generate the client.
- `nest-cli.json`, `tsconfig.json`, `tsconfig.build.json`: Nest and TypeScript settings.
- `vitest.config.ts`, `vitest.config.e2e.ts`: unit tests (`src/**/*.spec.ts`) and end-to-end tests (`test/*.e2e-spec.ts`).
- `.oxlintrc.json`, `.prettierrc`: lint and formatting rules. Lint skips `src/generated/`.
- `src/main.ts`: starts the service on `PORT` (3000), with the `/auth` prefix. Imports `demo-clock.ts` first.
- `src/demo-clock.ts`: the demo clock (business.md), the same as core's `shared/demo-clock.ts`: with `DEMO_CLOCK_OFFSET_MS` set, the service's `Date` is moved by that offset.
- `src/app.module.ts`: the root module; also exports the `/auth` prefix. Turns on request validation and the error filter, and provides the database client and audit writer to every module.
- `src/prisma.service.ts`: the database client, connected as `wasla_auth`.
- `src/audit.service.ts`: writes login and account events to `core.audit_log` (insert-only for this service), optionally in the caller's transaction, and `clientIp()`.
- `src/api-error.ts`, `src/api-exception.filter.ts`: the contract's error body, including `Retry-After` on 429 and `forbidden()` (403) for the admin routes; unexpected error logs are redacted so passwords, codes and tokens never leak. Test: `src/api-exception.filter.spec.ts`.
- `src/generated/`: the Prisma client, generated on install. Never edit it.
- `src/health.controller.ts`: `GET /auth/health`, for Docker and Uptime Kuma. Test: `health.controller.spec.ts`.
- `test/app.e2e-spec.ts`: end-to-end tests for the health endpoint and the auth check without a session.
- `test/permissions.e2e-spec.ts`: role-based permission matrix (KAN-34) for role-protected `/auth/*` routes (`/auth/staff*` for `ADMIN`, `/auth/walk-in-patients` for `RECEPTIONIST`) across unauthenticated callers (401) and all five roles (403 + `access.forbidden` audit for disallowed roles). Runs in CI without requiring a database.
- `test/security.e2e-spec.ts`: behavioral security tests (KAN-35) probing fail-closed `/auth/check` on hostile `Authorization` headers, OTP/phone log redaction, mass-assignment rejection, and redacted HTTP/log output under unexpected failures. Runs in CI without requiring a database.
- `test/access.e2e-spec.ts`: KAN-23 role-by-endpoint matrix driven by the OpenAPI contract, with an inventory of every registered auth route. Runs the real session checks and staff/receptionist guards with synthetic database sessions; verifies missing, unknown, expired, revoked and deactivated sessions, forged identity headers, denied-access auditing and audit failures. Public and authorized staff feature handlers stop at a test interceptor; the database tests verify their behavior.
- `test/auth.e2e-spec.ts`: sign-up, login, the auth check and logout against a real, migrated database, plus staff email login, keeping the two logins apart, the login checks on `auth.accounts`, the code limits, deactivation and DB grants. Skipped unless `DATABASE_URL` (as `wasla_auth`) and `SEED_DATABASE_URL` (as `wasla_migrator`) are set; CI's `database` job runs it.
- `test/recovery.e2e-spec.ts`: KAN-24 against the same real database: all-device logout, replay/expiry/guess limits, decoy recovery, concurrent requests and confirmations, profile ownership/validation, verified phone changes, login cooldowns for patients/staff/unknown identifiers, rollback on audit failure, secret redaction, and database grants. Runs alongside demo data in CI; no MinIO dependency. The endpoint/role matrix automatically includes all new routes.
- `test/walk-in.e2e-spec.ts`: KAN-37 desk registration against the same real database: receptionist sessions, input validation, new unverified accounts, unchanged existing patients, refused staff/inactive numbers, concurrent registrations, audit rollback/error redaction, and later app sign-up retaining the account ID and visits. Uses synthetic data and runs with the existing e2e command.
- `test/dependents.e2e-spec.ts`: KAN-53 real-session profile creation/listing, session refusal for managed accounts, invalid/existing-account selectors, audit rollback/redaction and database ownership/grant checks. Runs against the same throwaway migrated database.
