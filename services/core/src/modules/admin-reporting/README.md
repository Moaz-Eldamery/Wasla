# Admin & reporting module (IAdmin)

Departments, clinics, staff assignments, hospital statistics, the audit log viewer and the admin chatbot: everything under `/admin/*`. Admins only.

**Rule:** Other modules use this one only through its public services. Statistics are counts and averages only, never patient names. Accounts are read only through the columns `wasla_core` may see (never email). Every change is audited in the same transaction.

## Files

- `admin-reporting.module.ts`: the module.
- `admin.controller.ts`: every `/admin/*` route here, all `@Roles('ADMIN')`. Since KAN-59 also `GET /admin/approvals` and `POST /admin/approvals/{id}/decision`, through IClinical's `ApprovalsService` (the module imports `ClinicalModule`). Test: `admin.controller.spec.ts` (the chatbot route's role check and validation).
- `admin.dto.ts`: request bodies and queries (bilingual names, clinic details, statistics range, audit filters, approval decisions, chatbot question).
- `hospital-setup.service.ts`: departments and clinics (add, edit, deactivate, reactivate; never delete) and who works in each clinic. Only active staff with a clinic role can be assigned. Departments come in a fixed order: clinical, lab, radiology, each by English name. Test: `hospital-setup.service.spec.ts` (KAN-36).
- `statistics.service.ts`: visits per clinical department, average wait and no-show rate per Cairo day, with totals for the range (definitions in `business.md`). Test: `statistics.service.spec.ts` (KAN-39).
- `audit-log.service.ts`: searches the audit log by who, action and Cairo days, newest first, 50 per page, paged by id. Test: `audit-log.service.spec.ts` (KAN-62).
- `audit-actions.ts`: maps the dotted action names the services store (`auth.login`, `appointment.check_in`, ...) to the contract's `AuditAction`, and back for the filter. Add a new stored name here, or it shows as `OTHER`.
- `chatbot-statistics.ts`: the fixed statistics queries the chatbot may run, the check on the AI's reply, and the bilingual answer templates, formatted like the statistics page (KAN-52).
- `chatbot.service.ts`: `POST /admin/chatbot/messages`. Sends the question, today's Cairo date and the clinical departments to the AI service through the shared AI client; a statistics reply is run with `StatisticsService` and answered from `chatbot-statistics.ts` and checks the answer matches the contract's `ChatbotAnswer` (a `REFUSED` answer must carry a `refusalReason` and no sources); any failure is 503 `AI_UNAVAILABLE`. Tests: `chatbot.service.spec.ts`, `chatbot.integration.spec.ts` (mocked AI over HTTP) and `chatbot.cross.integration.spec.ts` (a local FastAPI fixture with mocked providers; run with `pnpm test:integration`, not part of `pnpm test`) (KAN-22).

Against a real database: `test/admin.e2e-spec.ts`.
- `knowledge-base.controller.ts`: the chatbot knowledge base: `GET/POST /admin/knowledge-base`, `GET/PUT /admin/knowledge-base/{entryId}`, `…/deactivate`, `…/reactivate` (admins), and `GET /knowledge-base/reviews`, `POST /knowledge-base/reviews/{versionId}/approve|reject` (doctors).
- `knowledge-base.service.ts`: calls the AI service's internal knowledge-base routes (entries live in `wasla_ai`), turns NOT_FOUND / INVALID into 404 / 409, audits every change (`knowledge_base.*`) and shows staff names instead of IDs (only `id` and `name` are read). Test: `knowledge-base.service.spec.ts`.
