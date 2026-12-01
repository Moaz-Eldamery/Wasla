# Clinical care module (IClinical)

Visit notes, test orders, lab results and releasing them to the patient.

**Rule:** Other modules use this one only through its public service. Patients never see a result before the doctor releases it.

## Files

- `clinical.module.ts`: registers and exports `ClinicalService` and `VisitNotesService`, the public services of IClinical, registers documents (KAN-57), and registers and exports `ApprovalsService` (KAN-59), which the admin module uses for the approval queue. Imports the appointments module for the follow-ups on the to-do list.
- `clinical.controller.ts`: the eight test/result endpoints in `contracts/openapi.yaml`, with role guards, bounded multipart uploads and private streamed downloads.
- `clinical.service.ts`: orders and lists tests, starts processing, stores/replaces results and releases them to the patient. The patient's results include the newest approved explanation once released. Row locks serialize test mutations and result reads; state changes and their audit entries commit together. Replaced or uncommitted objects are removed from private storage.
- KAN-38 calls the public NotificationsService only when a result is released. The saved generic inbox item commits with the release; uploads and awaiting-review results never create result-ready alerts.
- `clinical.dto.ts`: validates test orders and the lab status filter.
- `clinical.views.ts`: explicit database selections and contract response mapping; object keys never leave the service, and patient views hide unreleased file metadata.
- `result-upload.ts`: the inclusive 10 MB limit, PDF/JPEG/PNG signature and MIME checks, safe file names, and the lab's urgent flag and reason sent beside the file (KAN-56). Test: `result-upload.spec.ts`.
- `clinical.service.spec.ts`: patient visibility, storage/audit failures, release requirements and replacement cleanup tests.

- `visit-notes.controller.ts`: doctor latest/save/history endpoints and the patient's summary endpoint, with role checks and private/no-store response headers.
- `visit-notes.service.ts`: appends complete note snapshots without changing older rows. Locks the appointment before comparing `baseVersion`, returning `VERSION_CONFLICT` for stale edits. Audits reads and writes transactionally; unexpected database errors are redacted before logging. The patient path fetches only the latest summary and only for their own completed visit.
- `visit-notes.dto.ts`: validates the base version, clinical text (1–20,000 characters) and optional patient summary (up to 5,000). An omitted or null summary is stored as null in the new snapshot.
- `visit-notes.views.ts`: explicit doctor-view selections and contract response mapping; selects only the allowed author name from accounts.
- `visit-notes.service.spec.ts`: snapshot/version conflicts, summary isolation, completion gating, audited reads and error redaction.
- `documents.controller.ts`: the doctor's templates (`/doctors/me/document-templates`, list, add, change, delete) and a visit's documents (`/appointments/{appointmentId}/documents`, list and issue) (KAN-57). Doctors only.
- `documents.service.ts`: templates are the calling doctor's own (another's is "not found", audited as refused). Issuing needs the visit's own doctor and an `IN_CONSULTATION` or `COMPLETED` visit, and a template, if named, must be theirs; it saves a copy of the text. Audited without the text; database errors are redacted.
- `documents.dto.ts`: kind, title (1–120) and text (1–10,000), trimmed; issuing may name the template it started from.
- `documents.views.ts`: selections and contract mapping for `DocumentTemplate` and `IssuedDocument`.
- `documents.service.spec.ts`: own templates only, issuing rules, refusing another doctor's template, and error redaction.
- `approvals.controller.ts`: `GET` and `POST /appointments/{id}/approvals` (KAN-59), the visit's own doctor only. Admins decide through `/admin/approvals` in the admin module.
- `approvals.service.ts`: asking for a service approval (the visit's own doctor, an `IN_CONSULTATION` or `COMPLETED` visit), a visit's requests, the admin's list by status, and deciding a pending one (a rejection needs a comment; decided once). Views never include the patient. Audited.
- `approvals.dto.ts`: the request body (service 1–200, reason 1–1,000, trimmed).
- `approvals.service.spec.ts`: asking, the visit-status rule, no patient in admin views, list order, deciding once, and the comment on rejection.
- `doctor-todo.controller.ts`: `GET /doctors/me/to-do` (KAN-43), doctors only.
- `doctor-todo.service.ts`: the calling doctor's to-do list: results awaiting review (urgent ones first, KAN-56), visits from the last 30 days with no notes or no patient summary, and pending follow-ups (from `FollowUpsService`). Audited as `todo.read`. Test: `doctor-todo.service.spec.ts`.

- `result-explanations.controller.ts`: `GET/POST /tests/{testId}/explanation`, `POST …/draft`, `POST …/{version}/approve` and `…/reject`, doctors only (KAN-51).
- `result-explanations.service.ts`: the test's own doctor asks for an AI draft of a PDF result (sent through the shared AI client: only the test name and the file), writes or edits one, and approves or rejects drafts. Every change is a new version under the test's row lock, audited in the same transaction. A draft with flagged numbers can't be approved. `approvedFor()` gives `listMyResults` the newest approved version of each released test.
- `result-explanations.dto.ts`: validates the doctor's text (both languages, 1–4,000 characters each).
- `result-explanations.views.ts`: the contract's `ResultExplanation` and `ExplanationVersion` shapes.
- `result-explanations.service.spec.ts`: PDF-only drafting, versions, the number-mismatch block on approval, review rules and the patient's newest approved version.
