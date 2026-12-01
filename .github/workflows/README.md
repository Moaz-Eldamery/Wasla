# CI workflows

GitHub Actions workflows. GitHub only runs workflows from this exact folder.

## Files

- `ci.yml`: runs on every pull request and on `main`. Includes:
  - `node`: security & Compose isolation check (`ops/verify-security.mjs`), lint, unit tests, e2e tests (including role-permission matrices) and build for the apps, auth and core. Tests that need a database are skipped here.
  - `database`: starts Postgres with `database/init.sh`, applies the migrations as `wasla_migrator`, loads the demo data, then runs the auth e2e tests as `wasla_auth` and the core's as `wasla_core`, plus a real backup-and-restore verification drill (`ops/backup-db.sh` and `ops/restore-db.sh --verify-only`). Starts private MinIO for the clinical workflow tests. Covers sign-up/login, simultaneous bookings, check-in/queue, journey, test orders, private result uploads/release/download, ownership, audit logs and DB grants.
  - `ai`: ruff and pytest for the AI service.
  - `stack`: starts the whole stack with `docker compose` and seeds demo data. It checks that `/auth/health` answers through the gateway, that core routes are refused without a session, that a patient can sign up, log in and reach the core, that main clinical flows keep working with the AI service stopped while AI routes degrade gracefully (`ops/verify-ai-off.mjs`), that the live gateway resists header spoofing, untrusted CORS origins and oversized bodies (`ops/verify-gateway-security.mjs`), and that 100 concurrent virtual users stay under 2 seconds latency (`ops/load-test.mjs`).
  - `ha` (KAN-63): runs `ha-smoke.sh` against a new synthetic cluster, verifies read-only streaming replication, controlled server switching, database crash/promotion, surviving sessions/data, refusal of a fenced-primary restart and fail-closed gateway access; its exit trap removes only that test project. Deployment also requires this job.
