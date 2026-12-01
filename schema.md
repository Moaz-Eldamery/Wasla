# Database schema

The source of truth for the database. If a table or column isn't listed here, it doesn't exist yet.

- PostgreSQL 16 with pgvector, managed with Prisma.
- The Prisma schema for the clinical database lives at `database/clinical/schema.prisma`. This file must always match it.
- The AI database (`wasla_ai`) is migrated from `database/ai/` with its own Prisma config and migration history, separate from Clinical.
- Databases, schemas and DB users are created by `database/init.sh`.
- Update this file in the same change as any migration.
- Clinical migrations live in `database/clinical/migrations/` and run as `wasla_migrator`: the `migrate` service applies them on `docker compose up`, or run `pnpm db:migrate` with `MIGRATOR_DATABASE_URL` set. AI migrations live in `database/ai/migrations/` and use `AI_MIGRATOR_DATABASE_URL` via the separate `ai-migrate` service or `pnpm db:ai:migrate`. Each database has its own Prisma `_prisma_migrations` table in `public`.

## Databases, schemas and who can access them

The default stack uses one Postgres server with two databases. KAN-63's optional HA profile adds a physical streaming hot standby of the entire cluster (both databases and all grants), a private gateway TCP writer endpoint and controlled manual promotion. HA.md covers fencing, asynchronous replication limits and recovery. Each service connects with its own DB user, and the database itself blocks anything outside these grants.

| Database | Schema | Holds | DB users with access |
|---|---|---|---|
| `wasla_clinical` | `auth` | Accounts (patients and staff), private emergency contacts, password hashes, sessions, OTP codes and request counters | `wasla_auth`: read/write. `wasla_core`: read-only on `auth.accounts` (id, type, name, phone, roles, active) plus `REFERENCES` for foreign keys; **no access** to password hashes, contacts, sessions, OTP codes or request counters |
| `wasla_clinical` | `core` | Appointments, slots, queue, visits, notes, tests, results, notifications, push destinations/deliveries, dependents, journey, audit log, outbox | `wasla_core`: read/write (audit log: insert/read; dependents: read only; push devices: SELECT and UPDATE enabled only). `wasla_auth`: insert-only audit, SELECT/INSERT on dependents, SELECT/INSERT/UPDATE on push devices |
| `wasla_ai` | `public` | Knowledge-base entries and embeddings, wait-time model versions (the training history is synthetic and generated in code, not stored). **De-identified data only** | `wasla_ai`: schema usage and per-object runtime privileges; `wasla_migrator`: migration access only. The AI service has **no** user on `wasla_clinical` |

Tables in `core` may reference `auth` tables with foreign keys (same database), so an appointment can't point to a patient that doesn't exist.

### DB users (created by `database/init.sh`)

HA only: `database/ha-replication.sh` creates/updates `wasla_replicator` with LOGIN and REPLICATION, a dedicated password and physical slot `wasla_standby`. It has no application table grants; physical replication necessarily exposes the whole WAL stream. The slot retains at most 1 GB of WAL with this profile's server settings. Same-network SCRAM replication is allowed in pg_hba.conf. This provisioning is operational (not a Clinical/AI application migration) and also runs explicitly for an existing primary volume. Default single-node startup creates no replication role or slot.

| User | Used by | Can do |
|---|---|---|
| `wasla_migrator` | Prisma migrations for `wasla_clinical` and `wasla_ai`, never a running service | Owns `wasla_clinical` and the `auth` and `core` schemas, so it owns every Clinical table it creates. In `wasla_ai`, has `CONNECT` and `USAGE, CREATE` on `public`; AI application migrations grant `wasla_ai` object-specific runtime access. It does not own the AI database or manage extensions. Can create databases (Prisma's Clinical shadow database) |
| `wasla_auth` | auth service | Connects to `wasla_clinical`. Read/write on every table in `auth`. Sees the `core` schema but no table, except what a migration grants |
| `wasla_core` | core service | Connects to `wasla_clinical`. Read/write on every table in `core`. Sees the `auth` schema but no table, except what a migration grants |
| `wasla_ai` | AI service | Owns `wasla_ai`; has `USAGE` on `public` and only the table/sequence privileges explicitly granted by AI application migrations. It does not run migrations and can't connect to `wasla_clinical` |

- **Default rights:** `init.sh` sets default privileges, so every table the migrator creates in `auth` is read/write for `wasla_auth`, and every table in `core` is read/write for `wasla_core`. AI tables receive no schema-wide runtime defaults; each AI application migration grants only the required access to `wasla_ai`. Its Prisma migration log is excluded. Nobody else gets access by default.
- **Rights that go further** come from the migration that creates the table:
  - `auth.accounts`: `GRANT SELECT (id, type, name, phone, roles, active)` and `GRANT REFERENCES (id)` to `wasla_core`
  - `core.audit_log`: `GRANT INSERT` on the table and `USAGE` on its id sequence to `wasla_auth`, and `REVOKE UPDATE, DELETE, TRUNCATE` from `wasla_core`. A trigger also refuses those three for everyone (see "Raw SQL in the first migration")
- **Locked down:** the `public` schema of `wasla_clinical` is closed to everyone, and so is the `postgres` database.
- **Extensions:** `wasla_ai` has the `vector` extension (pgvector).

## Conventions

- Table and column names are `snake_case` in the database. The Prisma models use `PascalCase` and `camelCase` names mapped to them.
- IDs are `uuid`, except `core.audit_log` (`bigint`, auto-increment) and `core.journey_stages` (keyed by stage code).
- Every time column is `timestamptz(3)`, stored in UTC.
- Bilingual text is two columns, `*_ar` and `*_en`.

## Tables

### auth.accounts
Every patient and staff account.

| Column | Type | Null | Notes |
|---|---|---|---|
| id | uuid | no | primary key |
| type | AccountType | no | `PATIENT` or `STAFF` |
| name | text | no | |
| phone | text | yes | unique; E.164, e.g. `+201000000001`. Independent patients: required app login. Managed profiles: null. Staff: optional contact number, never a login |
| email | text | yes | unique, stored lowercase. Staff: required, their website login (work email). Patients: always null |
| password_hash | text | no | argon2. Only `wasla_auth` can read it |
| roles | StaffRole[] | no | empty for patients |
| active | boolean | no | default `true`. `false` = can't log in; sessions are revoked |
| managed_only | boolean | no | default false; KAN-53 profiles without independent login, phone or email. Auth-only column; not granted to core |
| phone_verified_at | timestamptz | yes | independent patients can't log in until set. Managed profiles must keep it null. Walk-in patients registered at the desk stay null until app sign-up |
| emergency_contact_name | text | yes | patient-editable emergency contact; paired with emergency_contact_phone |
| emergency_contact_phone | text | yes | Egyptian mobile number, paired with emergency_contact_name; neither column is granted to wasla_core |
| created_at | timestamptz | no | default now |
| updated_at | timestamptz | no | |

Indexes / constraints:
- unique `phone`; unique `email`
- check: patients have no roles (raw SQL, first migration)
- check `accounts_login_identifier`: an independent patient has a phone and no email; a managed patient may have no phone; staff have email (updated by `20261201125400_dependents`)
- check `accounts_managed_profile`: managed_only implies PATIENT, null phone/email/phone_verified_at (KAN-53). Session validation refuses managed-only accounts even if a session row exists.
- check `accounts_email_lowercase`: `email = lower(email)` (same migration)
- check `accounts_emergency_contact_pair`: both emergency-contact columns are null or both are set, with a nonblank name and Egyptian mobile number when set (raw SQL, migration `20261201030000_account_recovery`)

`wasla_core` can't read `email` (its column grant is `id, type, name, phone, roles, active`).

### auth.sessions
Login sessions. The client holds the token; only its hash is stored.

| Column | Type | Null | Notes |
|---|---|---|---|
| id | uuid | no | primary key |
| account_id | uuid | no | → `auth.accounts.id`, cascade delete |
| token_hash | text | no | unique; SHA-256 of the session token |
| created_at | timestamptz | no | default now |
| last_seen_at | timestamptz | no | updated by the auth check |
| expires_at | timestamptz | no | |
| revoked_at | timestamptz | yes | set on logout or deactivation |

Indexes: unique `token_hash`; `account_id`.

### auth.otp_codes
Phone verification codes. Rate limits for sending and checking codes are counted from this table.

| Column | Type | Null | Notes |
|---|---|---|---|
| id | uuid | no | primary key |
| account_id | uuid | no | → `auth.accounts.id`, cascade delete |
| purpose | OtpPurpose | no | |
| target_phone | text | yes | recovery/phone-change destination; null for existing registration codes; codes are bound to this number |
| code_hash | text | no | the 6-digit code is never stored in plain text |
| attempts | int | no | default 0; wrong guesses on this code |
| created_at | timestamptz | no | default now |
| expires_at | timestamptz | no | |
| consumed_at | timestamptz | yes | set when the code is used |

Indexes: (`account_id`, `purpose`, `created_at`); (`purpose`, `target_phone`, `created_at`).

Check `otp_codes_phone_change_target`: `target_phone` is set exactly for `PHONE_CHANGE` codes (raw SQL, migration `20261201162900_patient_self_service_notifications`).

### auth.rate_limits
Persistent login failure and recovery-send counters (KAN-24). The key is SHA-256 of scope and normalized identifier; raw phone numbers and emails are not stored here. Only `wasla_auth` has runtime access. Updates are serialized by a transaction-level advisory lock on the key.

| Column | Type | Null | Notes |
|---|---|---|---|
| key_hash | text | no | primary key; 64 lowercase hex characters |
| window_started_at | timestamptz(3) | no | start of the current counter window |
| attempts | int | no | default 0, nonnegative |
| attempted_at | timestamptz(3)[] | no | default empty array; recent attempt timestamps (at most five); rolling windows discard timestamps outside the period |
| blocked_until | timestamptz(3) | yes | end of a cooldown; null below the limit |

Migration `20261201030000_account_recovery` adds this table, the emergency-contact pair constraint, the OTP target phone and the two purpose values. Emergency contacts must have both fields set with a nonblank name and an Egyptian mobile number, or both null. Existing rows remain valid. No additional account-column grants are made to core.

### core.departments
Hospital departments. Clinical ones are booked; lab and radiology ones receive tests.

| Column | Type | Null | Notes |
|---|---|---|---|
| id | uuid | no | primary key |
| kind | DepartmentKind | no | |
| name_ar | text | no | |
| name_en | text | no | |
| active | boolean | no | default `true`. Inactive = hidden from booking; old appointments still show it |
| created_at | timestamptz | no | default now |

### core.clinics
A place in a department where patients go: a clinic room, the lab, a radiology room.

| Column | Type | Null | Notes |
|---|---|---|---|
| id | uuid | no | primary key |
| department_id | uuid | no | → `core.departments.id` |
| name_ar | text | no | |
| name_en | text | no | |
| building | text | no | |
| floor | text | no | |
| directions_ar | text | no | |
| directions_en | text | no | |
| active | boolean | no | default `true` |
| created_at | timestamptz | no | default now |

Indexes: `department_id`.

### core.staff_clinics
Which clinics each staff member works in (doctors, receptionists, lab staff). Set by an admin.

| Column | Type | Null | Notes |
|---|---|---|---|
| staff_id | uuid | no | → `auth.accounts.id` |
| clinic_id | uuid | no | → `core.clinics.id` |
| assigned_at | timestamptz | no | default now |

Indexes / constraints: primary key (`staff_id`, `clinic_id`); `clinic_id`.

### core.slots
A doctor's bookable time in a clinic. Each slot has its own start and end, so slot length isn't fixed.

| Column | Type | Null | Notes |
|---|---|---|---|
| id | uuid | no | primary key |
| doctor_id | uuid | no | → `auth.accounts.id` |
| clinic_id | uuid | no | → `core.clinics.id` |
| starts_at | timestamptz | no | |
| ends_at | timestamptz | no | |
| status | SlotStatus | no | default `OPEN` |
| status_reason | text | yes | why staff blocked or cancelled it; null exactly while `OPEN` |
| created_at | timestamptz | no | default now |

Indexes / constraints:
- unique (`doctor_id`, `starts_at`)
- (`clinic_id`, `starts_at`)
- check `ends_at > starts_at` (raw SQL)
- check `slots_status_reason`: `(status = 'OPEN') = (status_reason IS NULL)` (raw SQL, migration `20261124133000_schedules_walk_ins_follow_ups`)

A slot is **free** when it is `OPEN`, starts in the future, and has no active appointment.

### core.appointments
A patient's booking of a slot, and the visit that follows. There is no queue table: a doctor's queue in a clinic is the `CHECKED_IN` appointments whose slot has that doctor and clinic, ordered by `moved_up_at` (newest first, patients never moved after them), then `checked_in_at`, then `id` to break ties. A patient moved up (KAN-55) is at the front.

| Column | Type | Null | Notes |
|---|---|---|---|
| id | uuid | no | primary key |
| patient_id | uuid | no | → `auth.accounts.id` |
| slot_id | uuid | no | → `core.slots.id` |
| status | AppointmentStatus | no | default `BOOKED`. Allowed moves are in `business.md` |
| booked_at | timestamptz | no | default now |
| checked_in_at | timestamptz | yes | |
| started_at | timestamptz | yes | when the doctor called the patient in |
| completed_at | timestamptz | yes | |
| cancelled_at | timestamptz | yes | |
| cancel_reason | text | yes | set when staff cancel the slot (the reason they gave); the patient sees it |
| no_show_reason | text | yes | why the receptionist marked a no-show (KAN-26) |
| moved_up_at | timestamptz | yes | when a receptionist last moved this waiting patient to the front of their doctor's line (KAN-55) |
| move_up_reason | text | yes | the reason they gave; shown on the queue board |
| series_id | uuid | yes | → `core.appointment_series.id` (`ON DELETE SET NULL`), the repeating series it was booked in (KAN-60); indexed |
| rescheduled_at | timestamptz | yes | when a receptionist moved it to another slot because its doctor is away (KAN-54) |
| reschedule_reason | text | yes | the absence's reason; the patient sees it with the new time |
| updated_at | timestamptz | no | |

Indexes / constraints:
- `patient_id`; `slot_id`; (`status`, `checked_in_at`)
- **unique `slot_id` where `status <> 'CANCELLED'`** (raw SQL): one active booking per slot, enforced by the database

### core.doctor_absences
A doctor away for some Cairo days (KAN-54). Marking it blocks the doctor's free slots in those days.

| Column | Type | Null | Notes |
|---|---|---|---|
| id | uuid | no | primary key |
| doctor_id | uuid | no | → `auth.accounts.id` |
| from_day | date | no | first Cairo day away |
| to_day | date | no | last Cairo day away, included; not before `from_day` (raw SQL check) |
| reason | text | no | 1 to 300 characters (checked by the API); put on the blocked slots and on each booking moved |
| recorded_by_id | uuid | no | → `auth.accounts.id`, the receptionist |
| created_at | timestamptz | no | default now |

Index: (`doctor_id`, `to_day`).

### core.appointment_series
A repeating series of follow-up visits a receptionist booked from a visit (KAN-60). Each visit in it is a normal appointment with `series_id` set.

| Column | Type | Null | Notes |
|---|---|---|---|
| id | uuid | no | primary key |
| source_appointment_id | uuid | no | → `core.appointments.id`, the visit it was booked from |
| patient_id | uuid | no | → `auth.accounts.id` |
| doctor_id | uuid | no | → `auth.accounts.id`, the same doctor for every visit |
| clinic_id | uuid | no | → `core.clinics.id`, the same clinic for every visit |
| every_weeks | int | no | 1 to 52 (raw SQL check) |
| visits | int | no | how many were asked for, 2 to 12 (raw SQL check); days with no free slot were skipped |
| created_by_id | uuid | no | → `auth.accounts.id`, the receptionist |
| created_at | timestamptz | no | default now |
| cancelled_at | timestamptz | yes | set when the whole series is cancelled |
| cancel_reason | text | yes | the reason, also put on each visit it cancelled |

Index: `source_appointment_id`.
### core.dependents
Appointment-only delegation for new managed profiles (KAN-53). Existing independent patient accounts cannot be linked.

| Column | Type | Null | Notes |
|---|---|---|---|
| id | uuid | no | primary key and FK to auth.accounts.id; the managed profile |
| caregiver_id | uuid | no | FK to auth.accounts.id; the single caregiver |
| relationship | text | no | trimmed label, 1–100 characters |
| created_at | timestamptz | no | default now |

Index: (caregiver_id, created_at, id). Checks require distinct accounts and a nonblank bounded relationship. The insert/update trigger requires an active managed-only PATIENT profile and an active independent PATIENT caregiver. Foreign keys restrict deletes and cascade key updates. Auth has SELECT/INSERT only; core has SELECT only (default write grants revoked); AI has no access. Neither runtime service can transfer or delete ownership.

### core.follow_up_requests
A doctor asks the patient to come back in about N weeks (KAN-43). Pending until the patient books a visit with the same doctor; then `booked_appointment_id` points to it. Rules are in `business.md`.

| Column | Type | Null | Notes |
|---|---|---|---|
| id | uuid | no | primary key |
| appointment_id | uuid | no | → `core.appointments.id`, **unique**: the visit it was requested in, one request per visit |
| patient_id | uuid | no | → `auth.accounts.id` |
| doctor_id | uuid | no | → `auth.accounts.id`, the visit's doctor |
| due_on | date | no | the visit's Cairo day plus the weeks asked for |
| note | text | yes | shown to the patient |
| booked_appointment_id | uuid | yes | → `core.appointments.id` (`ON DELETE SET NULL`), **unique**: the visit that fulfils it; null while pending |
| created_at | timestamptz | no | default now |
| updated_at | timestamptz | no | |

Indexes: (`doctor_id`, `booked_appointment_id`) for the doctor's pending list; (`patient_id`, `doctor_id`) for linking a new booking.

### core.visit_note_versions
Every saved version of a visit's notes. Never updated: each edit inserts the next version.

| Column | Type | Null | Notes |
|---|---|---|---|
| id | uuid | no | primary key |
| appointment_id | uuid | no | → `core.appointments.id` |
| version | int | no | 1, 2, 3… |
| clinical_notes | text | no | doctor only |
| patient_summary | text | yes | what the patient sees once the visit is completed |
| author_id | uuid | no | → `auth.accounts.id` |
| created_at | timestamptz | no | default now |

Indexes / constraints: unique (`appointment_id`, `version`).

### core.test_orders
A lab or radiology test a doctor ordered during a visit.

| Column | Type | Null | Notes |
|---|---|---|---|
| id | uuid | no | primary key |
| appointment_id | uuid | no | → `core.appointments.id` |
| clinic_id | uuid | no | → `core.clinics.id`; a clinic of a `LAB` or `RADIOLOGY` department |
| test_name | text | no | |
| instructions | text | yes | |
| status | TestStatus | no | default `REQUESTED` |
| ordered_by_id | uuid | no | → `auth.accounts.id` |
| ordered_at | timestamptz | no | default now |
| started_at | timestamptz | yes | |
| released_at | timestamptz | yes | |
| released_by_id | uuid | yes | → `auth.accounts.id` |
| urgent | boolean | no | default false. The lab flagged a critical result when uploading it (KAN-56); the doctor sees it first. Never shown to the patient |
| urgent_reason | text | yes | why the lab flagged it; null unless `urgent` |

Indexes: `appointment_id`; (`clinic_id`, `status`).

### core.test_result_files
The uploaded result file for a test. The file itself is in the private MinIO bucket.

| Column | Type | Null | Notes |
|---|---|---|---|
| id | uuid | no | primary key |
| test_order_id | uuid | no | unique; → `core.test_orders.id` |
| storage_key | text | no | unique; MinIO object key |
| file_name | text | no | |
| content_type | text | no | `application/pdf`, `image/jpeg` or `image/png` (raw SQL check) |
| size_bytes | int | no | 1 to 10 485 760 (raw SQL check) |
| uploaded_by_id | uuid | no | → `auth.accounts.id` |
| uploaded_at | timestamptz | no | default now |

### core.result_explanations
Plain-language explanations of a result, one row per version (KAN-51, migration `20261130135000_result_explanations`). Rows are never deleted and their text is never edited: a doctor's edit is a new version. The patient sees only the newest `APPROVED` version, and only once the test is `RELEASED`. Read/write for `wasla_core` through `init.sh`'s defaults.

| Column | Type | Null | Notes |
|---|---|---|---|
| id | uuid | no | primary key |
| test_order_id | uuid | no | → `core.test_orders.id` |
| version | int | no | 1, 2, 3… per test |
| status | ExplanationStatus | no | default `DRAFT`; set once to `APPROVED` or `REJECTED` |
| source | ExplanationSource | no | `AI` (drafted from the PDF) or `DOCTOR` (written or edited) |
| text_en, text_ar | text | no | the explanation in both languages |
| flagged_numbers | jsonb | no | default `[]`; `[{value, language}]` numbers in an AI draft that don't match the report. Must be empty to approve |
| created_by_id | uuid | no | → `auth.accounts.id`, the doctor who asked for or wrote it |
| created_at | timestamptz | no | default now |
| reviewed_by_id | uuid | yes | → `auth.accounts.id`, who approved or rejected it |
| reviewed_at | timestamptz | yes | |

Indexes / constraints: unique (`test_order_id`, `version`).

### core.journey_stages
What the patient sees at each stage of a visit. Data, not code: change the text here, not in the apps. Seeded by migration `20261106083500_journey_stages` with all six stages (`BOOKED`, `CHECKED_IN`, `WITH_DOCTOR`, `TEST_ORDERED`, `RESULT_READY`, `DONE`).

| Column | Type | Null | Notes |
|---|---|---|---|
| code | JourneyStageCode | no | primary key |
| sort_order | int | no | |
| title_ar | text | no | |
| title_en | text | no | |
| next_step_ar | text | no | |
| next_step_en | text | no | |
| location | JourneyLocation | no | where the "go here" location comes from |

### core.service_approvals
A doctor asks for a service to be approved for a visit; an admin decides (KAN-59). Admins never see the patient.

| Column | Type | Null | Notes |
|---|---|---|---|
| id | uuid | no | primary key |
| appointment_id | uuid | no | → `core.appointments.id` |
| doctor_id | uuid | no | → `auth.accounts.id`, the visit's doctor who asked |
| service | text | no | 1 to 200 characters (checked by the API) |
| reason | text | no | 1 to 1,000 characters (checked by the API) |
| status | ApprovalStatus | no | default `PENDING` |
| decided_by_id | uuid | yes | → `auth.accounts.id`, the admin who decided |
| decided_at | timestamptz | yes | |
| decision_comment | text | yes | required by the API when rejecting |
| created_at | timestamptz | no | default now |
| updated_at | timestamptz | no | |

Indexes: (`status`, `created_at`); `appointment_id`. Check `service_approvals_decision` (raw SQL): `decided_by_id` and `decided_at` are set exactly when the status isn't `PENDING`.

### core.referrals
A doctor refers a patient from a visit to another clinical department (KAN-58). Its status isn't stored: pending while `booked_appointment_id` is null, booked once a visit is linked, completed when that visit is `COMPLETED`, cancelled once `cancelled_at` is set.

| Column | Type | Null | Notes |
|---|---|---|---|
| id | uuid | no | primary key |
| appointment_id | uuid | no | → `core.appointments.id`, the visit it was made in |
| patient_id | uuid | no | → `auth.accounts.id` |
| doctor_id | uuid | no | → `auth.accounts.id`, the referring doctor |
| department_id | uuid | no | → `core.departments.id`, the clinical department referred to |
| reason | text | no | 1 to 500 characters (checked by the API). Shown to the receiving doctor, never to receptionists |
| booked_appointment_id | uuid | yes | → `core.appointments.id` (`ON DELETE SET NULL`), **unique**: the visit booked for it; null while pending |
| cancelled_at | timestamptz | yes | set when the referring doctor cancels it |
| created_at | timestamptz | no | default now |
| updated_at | timestamptz | no | |

Indexes: (`department_id`, `cancelled_at`, `booked_appointment_id`); `appointment_id`.

### core.document_templates
A doctor's own reusable text (KAN-57). Only that doctor sees or uses it.

| Column | Type | Null | Notes |
|---|---|---|---|
| id | uuid | no | primary key |
| doctor_id | uuid | no | → `auth.accounts.id`, the owner |
| kind | DocumentKind | no | |
| title | text | no | 1 to 120 characters (checked by the API) |
| body | text | no | 1 to 10,000 characters (checked by the API) |
| created_at | timestamptz | no | default now |
| updated_at | timestamptz | no | |

Index: (`doctor_id`, `kind`).

### core.issued_documents
A document a doctor issued in a visit (KAN-57): a copy of the finished text, never changed.

| Column | Type | Null | Notes |
|---|---|---|---|
| id | uuid | no | primary key |
| appointment_id | uuid | no | → `core.appointments.id` |
| kind | DocumentKind | no | |
| title | text | no | |
| body | text | no | |
| template_id | uuid | yes | → `core.document_templates.id` (`ON DELETE SET NULL`); the template it started from |
| issued_by_id | uuid | no | → `auth.accounts.id`, the visit's doctor |
| issued_at | timestamptz | no | default now |

Index: (`appointment_id`, `issued_at`). Raw SQL in `20261130223000_document_templates`: `wasla_core` has no `UPDATE` or `DELETE` on this table, so an issued document can only be added.

### core.audit_log
Who did what, when. Append-only.

| Column | Type | Null | Notes |
|---|---|---|---|
| id | bigint | no | primary key, auto-increment |
| occurred_at | timestamptz | no | default now |
| actor_id | uuid | yes | → `auth.accounts.id`; null when unknown (e.g. failed login for an unknown phone) |
| actor_type | AccountType | yes | |
| action | text | no | dotted name, e.g. `auth.login`, `appointment.book`, `result.download` |
| entity_type | text | yes | e.g. `appointment`, `test_order` |
| entity_id | text | yes | |
| outcome | AuditOutcome | no | |
| ip | text | yes | |
| details | jsonb | yes | extra context. No names, phone numbers or medical content |

Indexes: `occurred_at`; (`actor_id`, `occurred_at`); (`entity_type`, `entity_id`).

Constraints: a trigger refuses every `UPDATE`, `DELETE` and `TRUNCATE` (raw SQL), on top of the grants.

### core.notifications
The patient-owned bilingual inbox (KAN-38). Notification creation shares the originating visit/result transaction. History has no automatic deletion. Patients may mark only their own items read.

| Column | Type | Null | Notes |
|---|---|---|---|
| id | uuid | no | primary key |
| patient_id | uuid | no | → auth.accounts.id; inbox owner |
| appointment_id | uuid | no | → core.appointments.id |
| test_id | uuid | yes | → core.test_orders.id; present exactly for RESULT_READY |
| kind | NotificationKind | no | booking confirmed, cancellation, released result, turn close or appointment reminder |
| title_ar, title_en | text | no | saved bilingual title |
| body_ar, body_en | text | no | saved generic bilingual message; no clinical content |
| dedupe_key | text | yes | unique when present; one turn-close per appointment and one released-result alert per test |
| created_at | timestamptz | no | default now |
| read_at | timestamptz | yes | first read time, preserved by retries |
| reminder_starts_at | timestamptz(3) | yes | appointment start snapshot for a reminder; worker skips changed starts |

Indexes: unique dedupe_key (multiple nulls allowed); (patient_id, created_at DESC, id DESC) for inbox pagination; (appointment_id, reminder_starts_at) for reminder scans. Foreign keys restrict deletion and cascade key updates. Raw check notifications_result_test requires a test ID exactly for RESULT_READY. Existing default core grants apply; auth/AI receive no access.

### core.push_devices (KAN-61)
Opt-in destinations bound by Auth to actual patient sessions. Core cannot read auth.sessions and instead checks enabled, expiry and active patient. Session revocation disables destinations atomically through a SECURITY DEFINER trigger owned by the migrator; tokens are never logged or returned. Auth serializes registration with revocation and replaces the token's former owner on a shared device.

| Column | Type | Null | Notes |
|---|---|---|---|
| id | uuid | no | primary key |
| patient_id | uuid | no | FK auth.accounts.id |
| session_id | uuid | no | FK auth.sessions.id, cascade delete |
| token | text | no | unique ExpoPushToken/ExponentPushToken, checked pattern and max 256 characters |
| language | text | no | checked ar/en |
| enabled | boolean | no | default true; core may update only this column |
| expires_at | timestamptz(3) | no | mirrored session expiry |
| created_at | timestamptz(3) | no | default now |

Indexes: unique token; (patient_id, enabled); session_id. Binding trigger rejects inactive/managed/staff accounts and mismatched, expired or revoked sessions. Auth SELECT/INSERT/UPDATE; core SELECT plus UPDATE(enabled), no INSERT/DELETE/TRUNCATE.

### core.push_deliveries (KAN-61)
Durable jobs created in the inbox transaction, one per new notification and opted-in device. Session snapshots prevent old jobs from reaching a new user or login on a shared device. Provider receipts describe provider acceptance, never guaranteed device display. Delivery is at least once: a crash after provider acceptance can produce a generic duplicate.

| Column | Type | Null | Notes |
|---|---|---|---|
| id | uuid | no | primary key |
| notification_id | uuid | no | FK notifications.id |
| device_id | uuid | no | FK push_devices.id, cascade delete |
| session_id | uuid | no | session snapshot, no auth access needed |
| status | text | no | checked PENDING/RECEIPT/SENT/FAILED/SKIPPED; default PENDING |
| attempts | integer | no | nonnegative, default 0; reset when awaiting receipt |
| retry_at | timestamptz(3) | no | next due time, default now |
| locked_until | timestamptz(3) | yes | recoverable two-minute lease |
| claim_id | uuid | yes | lease owner; stale workers cannot update a reclaimed job |
| ticket_id | text | yes | Expo receipt identifier, private |
| created_at | timestamptz(3) | no | default now |

Indexes: unique(notification_id, device_id); (status, retry_at). Core default grants only; no auth/AI delivery access. No clinical text is copied to jobs.

### core.outbox_events
Live-update events (KAN-27). Each is written in the same transaction as the change it describes, with `publishEvent()` (`services/core/src/events/outbox.ts`); the poller in that folder delivers it to `realtime/`. Payloads hold only IDs, never names, phone numbers or medical content. Messages and who hears them: `contracts/events.md`.

| Column | Type | Null | Notes |
|---|---|---|---|
| id | bigint | no | primary key, auto-increment; delivery order |
| type | text | no | `appointment.changed`, `test.changed`, `slots.changed`, `notifications.changed` or `notification.changed` |
| payload | jsonb | no | only IDs: appointment/test/clinic, or the inbox owner's patient ID and optional notification ID |
| created_at | timestamptz | no | default now |
| published_at | timestamptz | yes | set when the poller delivers it; null while new. Delivered rows are deleted after a day |

Index: (`published_at`, `id`).

### public.knowledge_base_entries
De-identified hospital information used by the admin chatbot (and the symptom checker's referral guidance). Admins edit it on the website; this table holds the text in use, and `knowledge_base_versions` keeps every change. The repo file only seeds entries whose `source_id` doesn't exist yet: a sync never overwrites or deactivates an entry. Entries are switched off, never deleted.

| Column | Type | Null | Notes |
|---|---|---|---|
| id | uuid | no | primary key |
| source_id | varchar(64) | no | unique stable ID from the source dataset |
| slug | varchar(128) | no | unique source slug |
| category | varchar(64) | no | |
| title_en, title_ar | text | no | bilingual titles |
| content_en, content_ar | text | no | bilingual content |
| data_type | varchar(64) | no | e.g. `synthetic_demo` |
| is_active | boolean | no | default `true`; inactive entries are excluded from retrieval |
| published_version | int | yes | the version in use (migration `20261201103855_knowledge_base_versions`); null until a doctor first approves a new referral entry, which is never retrieved before that |
| created_at, updated_at | timestamptz(3) | no | UTC; defaults to now |

Indexes: unique `source_id`; unique `slug`; `category`.

### public.knowledge_base_versions
Every change to a knowledge-base entry (migration `20261201103855_knowledge_base_versions`, which gave each existing entry a published version 1). Never deleted. Hospital information is `PUBLISHED` at once; a change that is, or was, in `referrals` is `PENDING_REVIEW` until a doctor approves (`PUBLISHED`) or rejects (`REJECTED`) it; a newer change makes a waiting one `SUPERSEDED`.

| Column | Type | Null | Notes |
|---|---|---|---|
| id | uuid | no | primary key |
| entry_id | uuid | no | → `public.knowledge_base_entries.id` |
| version | int | no | 1, 2, 3… per entry |
| category, title_en, title_ar, content_en, content_ar | varchar(64) / text | no | the text of this version |
| status | varchar(16) | no | `PUBLISHED`, `PENDING_REVIEW`, `REJECTED` or `SUPERSEDED` (check constraint) |
| changed_by | uuid | yes | the staff account (in `wasla_clinical`) that made the change; null for the seed file |
| changed_at | timestamptz(3) | no | defaults to now |
| reviewed_by, reviewed_at | uuid / timestamptz(3) | yes | the doctor who approved or rejected it, and when |
| review_comment | text | yes | the doctor's reason |

Indexes: unique (`entry_id`, `version`); `status`. The `wasla_ai` runtime role has `SELECT`, `INSERT` and `UPDATE` (a review only changes `status`); no delete.

### public.knowledge_base_embeddings
One normalized Gemini document vector per active source entry and language. The model and source-content hash allow safe refreshes after content or model changes.

| Column | Type | Null | Notes |
|---|---|---|---|
| entry_id | uuid | no | primary key part; foreign key to `public.knowledge_base_entries.id`, cascade delete |
| language | varchar(2) | no | primary key part; `en` or `ar` |
| model | varchar(128) | no | `gemini-embedding-2`, or `ollama/bge-m3` with local models (padded to 1536). Search only uses the configured model's rows |
| content_hash | char(64) | no | SHA-256 of model, language, title and content |
| embedding | vector(1536) | no | pgvector; HNSW cosine index |
| created_at, updated_at | timestamptz(3) | no | UTC; defaults to now |

Indexes: primary key (`entry_id`, `language`); HNSW cosine similarity on `embedding`.

The `wasla_ai` runtime role has `SELECT`, `INSERT`, and `UPDATE` on these two tables only. It has no delete privilege and cannot access `_prisma_migrations`.

### public.wait_time_models
Versions of the learned wait-time model (KAN-47, KAN-48; migration `20261130140443_wait_time_models`). One row per training run, never updated or deleted: the model, its test on visits it never saw, and whether it passed the gate. The newest `enabled` row is used; with none, the core keeps the simple estimate. Queue facts only, no patient data.

| Column | Type | Null | Notes |
|---|---|---|---|
| version | int | no | primary key; 1, 2, 3… |
| algorithm | varchar(64) | no | currently `linear_least_squares_v1` |
| features | jsonb | no | the feature names, in order; a model whose features don't match the code is ignored |
| coefficients | jsonb | no | one number per feature |
| training_visits, test_visits | int | no | how many visits it learned from and was tested on (the most recent, at least 500) |
| mae_model, mae_simple | double precision | no | average error in minutes on the test visits, the model's and the simple estimate's |
| enabled | boolean | no | true only if `mae_model` is at least 10% below `mae_simple` and there were at least 500 test visits |
| data_source | varchar(64) | no | currently `synthetic_demo` |
| created_at | timestamptz(3) | no | UTC; defaults to now |

The `wasla_ai` runtime role has `SELECT` and `INSERT` on this table only: training adds rows, nothing changes them.

## Enums

| Enum | Schema | Values |
|---|---|---|
| AccountType | auth | `PATIENT`, `STAFF` |
| StaffRole | auth | `RECEPTIONIST`, `DOCTOR`, `LAB`, `ADMIN` |
| OtpPurpose | auth | `PHONE_VERIFICATION`, `PASSWORD_RESET`, `PHONE_CHANGE` |
| DepartmentKind | core | `CLINICAL`, `LAB`, `RADIOLOGY` |
| SlotStatus | core | `OPEN`, `BLOCKED`, `CANCELLED` |
| AppointmentStatus | core | `BOOKED`, `CHECKED_IN`, `IN_CONSULTATION`, `COMPLETED`, `CANCELLED`, `NO_SHOW` |
| TestStatus | core | `REQUESTED`, `IN_PROGRESS`, `AWAITING_REVIEW`, `RELEASED` |
| ExplanationStatus | core | `DRAFT`, `APPROVED`, `REJECTED` |
| ExplanationSource | core | `AI`, `DOCTOR` |
| JourneyStageCode | core | `BOOKED`, `CHECKED_IN`, `WITH_DOCTOR`, `TEST_ORDERED`, `RESULT_READY`, `DONE` |
| JourneyLocation | core | `APPOINTMENT_CLINIC`, `TEST_CLINIC`, `NONE` |
| AuditOutcome | core | `SUCCESS`, `DENIED`, `FAILED` |
| DocumentKind | core | `PRESCRIPTION`, `MEDICAL_REPORT`, `SICK_NOTE` |
| ApprovalStatus | core | `PENDING`, `APPROVED`, `REJECTED` |
| NotificationKind | core | `BOOKING_CONFIRMED`, `APPOINTMENT_CANCELLED`, `RESULT_READY`, `TURN_CLOSE`, `APPOINTMENT_REMINDER` |

## Raw SQL in the first migration

Prisma can't express these, so they are written by hand at the end of `database/clinical/migrations/20261105121531_init/migration.sql`:

1. `CREATE UNIQUE INDEX appointments_one_active_per_slot ON core.appointments (slot_id) WHERE status <> 'CANCELLED';`
2. Check on `core.slots`: `ends_at > starts_at`.
3. Checks on `core.test_result_files`: `size_bytes BETWEEN 1 AND 10485760`, and `content_type IN ('application/pdf', 'image/jpeg', 'image/png')`.
4. Check on `auth.accounts`: `type = 'STAFF' OR roles = '{}'`.
5. A trigger on `core.audit_log` that raises an error on `UPDATE`, `DELETE` and `TRUNCATE`.
6. The grants listed under "DB users" above, under "Rights that go further".

## Raw SQL in later migrations

- `20261106152244_staff_email_login`: checks `accounts_login_identifier` and `accounts_email_lowercase` on `auth.accounts` (see that table). It also gives staff accounts that existed before it a placeholder email, `staff-<id>@wasla.invalid`, to be replaced with the person's real work email.
- `20261124133000_schedules_walk_ins_follow_ups`: check `slots_status_reason` on `core.slots` (see that table).
- `20261201030000_account_recovery`: paired optional emergency-contact check on `auth.accounts`; nonnegative attempts and 64-character SHA-256 counter-key checks on `auth.rate_limits`.
- `20261130233000_doctor_absences`: check `doctor_absences_days` on `core.doctor_absences` (see that table).
- `20261130231500_appointment_series`: checks `appointment_series_every_weeks` and `appointment_series_visits` on `core.appointment_series` (see that table).
- `20261130230000_service_approvals`: check `service_approvals_decision` on `core.service_approvals` (see that table).
- `20261130223000_document_templates`: revokes `UPDATE` and `DELETE` on `core.issued_documents` from `wasla_core`.
- `20261201162800_auth_recovery_otp_purposes`: idempotently adds the `PASSWORD_RESET` and `PHONE_CHANGE` OTP purposes, which are already present from `20261201030000_account_recovery`.
- `20261201162900_patient_self_service_notifications`: adds the remaining OTP target-phone constraint/index only. Emergency contacts and the patient-owned notifications table are already created by `20261201030000_account_recovery` and `20261201093800_notifications`, respectively.

- `20261201093800_notifications`: check `notifications_result_test` on `core.notifications`; test IDs are present exactly for released-result notifications.
- `20261201125400_dependents`: managed-only account/login checks, dependency relationship checks and ownership validation trigger; auth SELECT/INSERT and core SELECT-only grants on core.dependents.
- `20261201132500_push_reminders`: device/delivery checks, grants, session binding and atomic session-revocation trigger. Adds reminder kind and start snapshot.
