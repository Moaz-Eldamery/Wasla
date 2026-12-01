# API contract

KAN-61 adds private patient-only GET/PUT/DELETE `/auth/me/push-device`, session opt-in status without tokens and the APPOINTMENT_REMINDER inbox kind. Both frontend type files are regenerated. Push public payloads contain only a fixed generic prompt and inbox destination.

The agreed API that every app and service follows. The fake server reads it, and each frontend generates its `lib/api-types.ts` from it.

**Rule:** Change the contract first, then the code. CI fails if the generated types are out of date.

## Files

- `openapi.yaml`: every endpoint the apps and the gateway use, with request, response and errors. Each operation names the service that serves it (`x-service`) and who may call it (`x-roles`). The top of the file holds the forward-auth contract (what `GET /auth/check` returns and which `X-User-*` headers reach the core) and the rules every endpoint follows. `pnpm mock` serves it on port 4010.
- `mock.mjs`: what `pnpm mock` runs. Prism reads one document, so it joins `openapi.yaml` and every file in `drafts/` into a temporary file (stopping if a draft repeats a contract path or schema) and serves that on port 4010. Only on the mock, login and `GET /auth/me` answer as a staff member with every role, so each staff screen can be opened.
- `drafts/`: endpoints a frontend is built against before they are agreed (see `drafts/README.md`).
- `events.md`: the live-update connection and its `changed` messages (who hears what), and the outbox events behind them (KAN-27).

KAN-24 adds patient password recovery, private profile replacement and verified phone changes under `/auth`. The phone request and confirmation payloads, profile/contact shapes, role boundaries and code limits are in `openapi.yaml`; KAN-29 builds their mobile screens. Patient and staff login also enforce the documented failure cooldown.

KAN-25 adds patient-only `POST /appointments/{appointmentId}/cancel` and `/reschedule`. BOOKED visits can change until check-in, including late visits. Rescheduling accepts a future slot ID and preserves the appointment ID and original booking time; a conflict leaves the original booking intact. The generated types in both frontends include these operations.

KAN-37 completes the existing walk-in contracts: desk registration reuses a concurrently created patient without overwriting credentials, and new accounts commit with their audit entry. Walk-in booking checks in immediately; ticket positions follow the queue board's priority and tie-breaking order. Database suites cover both services without changing response shapes.

KAN-38 adds the patient-only saved inbox (`GET /me/notifications`, 50 per page with owned cursor and total unread count) and idempotent mark-read (`POST /notifications/{notificationId}/read`). Messages are bilingual, generic and private; creation commits with the originating visit/result change. Both frontends' generated types include the new shapes and operations. `events.md` describes the content-free inbox live pulse.

KAN-40 adds private patient-only `GET /me/follow-ups` and PatientFollowUp, extending the existing doctor request shape with a nullable active booking department. Patients book using the existing appointment endpoint; concurrent bookings claim successive oldest pending requests for the same doctor. Doctor request and to-do endpoints retain their existing role boundaries.

KAN-53 adds patient-session-only profile list/create under `/auth/me/dependents`, plus appointment list/book/cancel/reschedule under `/dependents/{dependentId}/appointments`. A profile is newly created without login identifiers; it never links an existing account or grants clinical reads. Actor identity remains the caregiver, patient identity remains the dependent. Both frontends' generated types include the new operations.
