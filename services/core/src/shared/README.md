# Shared code

Code several modules use, as files (not sub-folders): the database client, who is calling and the role check, clinical record ownership, the audit log writer, the error format, Cairo time, private file storage (MinIO), and the AI service client.

**Rule:** Only the AI client here talks to the AI service.

## Files

- `shared.module.ts`: global module. Provides the database client, audit writer, record access, file storage and AI client, and turns on the role guard, the error filter and request validation for every route.
- `prisma.service.ts`: the database client, connected as `wasla_core`. Only `select` the allowed account columns (see the file).
- `caller.ts`: reads the gateway's `X-User-*` headers into a `Caller`, `hasRole()`, and the `@CurrentCaller()` parameter decorator. Test: `caller.spec.ts`.
- `roles.guard.ts`: `@Roles(...)` and the guard behind it: 401 without valid identity headers, 403 (audited) for the wrong role.
- `audit.service.ts`: appends to `core.audit_log`, optionally inside a transaction.
- `api-error.ts`: `ApiError` (the contract's error body), `notFound()`, and `IdPipe` for `:id` parameters.
- `api-exception.filter.ts`: turns every error into the contract's error body; unknown errors become 500 `INTERNAL` with redacted logs (no medical notes, passwords or codes). Test: `api-exception.filter.spec.ts`.
- `demo-clock.ts`: the demo clock (business.md). With `DEMO_CLOCK_OFFSET_MS` set, replaces the global `Date` so `new Date()` and `Date.now()` are moved by that offset; imported first in `main.ts`. `withRealClock()` runs a call on the real time, for servers that check the signing time (MinIO). Test: `demo-clock.spec.ts`.
- `cairo-time.ts`: Cairo calendar days and wall-clock times ↔ UTC instants, daylight saving included. Test: `cairo-time.spec.ts`.
- `validators.ts`: `IsCairoDay`, for `YYYY-MM-DD` query parameters (`@Validate(IsCairoDay)`).
- `clinic.views.ts`: the contract's `Clinic` shape, `clinicSelect` and `toClinicView()`, used by every module that returns a clinic (appointments, patient journey).

- `record-access.service.ts`: checks the ordering doctor, the visit's doctor/clinic assignment, the lab clinic assignment, or patient ownership and release state before accessing clinical records. `patientVisit()` checks ownership before the visit summary can be loaded. Denials are audited outside the caller's transaction so rollback cannot erase them. Test: `record-access.service.spec.ts`.
- `file-storage.service.ts`: lazy MinIO client for private result uploads, reads and removal. Uses `MINIO_ENDPOINT`, `MINIO_ACCESS_KEY`, `MINIO_SECRET_KEY` and `MINIO_RESULTS_BUCKET`; never creates public or signed links. Every call runs inside `withRealClock()`, so uploads and downloads work with the demo clock on.
- `ai-client.service.ts`: `AiClientService.post()`, the only call to the AI service (`AI_SERVICE_URL`). Waits `AI_TIMEOUT_MS` (default 15 s; raise it for a local model) unless the caller gives its own; any failure or a payload that fails the caller's check becomes 503 `AI_UNAVAILABLE`. Never logs what it sends or gets back. Covered by `modules/admin-reporting/chatbot.service.spec.ts`.
