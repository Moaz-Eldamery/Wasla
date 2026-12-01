# Identity

KAN-61: `push-device.controller.ts` and `push-device.service.ts` implement GET/PUT/DELETE `/auth/me/push-device` behind PatientGuard. Registrations use account/session locks, bind only to the validated bearer session, replace a shared token's owner, and audit without destinations. Status/opt-out select only the current session. Core cannot bind destinations. Database session-revocation triggers also disable push. Tests: `test/push-device.e2e-spec.ts` plus the contract-driven role matrix.

Accounts: patient registration, profile and emergency contact, phone change, staff accounts.

**Rule:** Staff routes are for admins only; walk-in registration is for receptionists only. `/auth/*` comes through the gateway without its auth check, so `AdminGuard` and `ReceptionistGuard` check the session and the role themselves (401, then an audited 403) before any validation runs.

## Files

- `identity.module.ts`: the module.
- `identity.controller.ts`: `POST /auth/register`.
- `identity.service.ts`: patient sign-up: creates an unverified patient (or starts an unverified one over) and sends a code. Walk-in registration: a receptionist creates an unverified patient with a password nobody knows (no code is sent), or gets the patient who already has that phone. New accounts and audit entries commit together; concurrent registrations reuse the winning patient unchanged through INSERT ON CONFLICT. Unexpected registration failures are redacted before logging. Tests: `identity.service.spec.ts` and `test/walk-in.e2e-spec.ts`.
- `dto/register.dto.ts`: the sign-up body.
- `staff.controller.ts`: `GET` and `POST /auth/staff`, `PUT /auth/staff/{id}/roles`, `POST /auth/staff/{id}/deactivate` and `/reactivate` (KAN-36).
- `staff.service.ts`: staff accounts: list and search (name, email, phone), add with a one-time temporary password (only its hash is stored), change roles, deactivate (revokes every session in the same transaction) and reactivate. `requireRole()` is the session-and-role check both guards use. An admin can't deactivate themselves or drop their own admin role. Every change is audited (`staff.*`). Test: `staff.service.spec.ts`; against a real database: `test/staff.e2e-spec.ts`.
- `admin.guard.ts`: `AdminGuard` and `@CurrentAdmin()`: only a signed-in admin gets through.
- `reception.guard.ts`: `ReceptionistGuard` and `@CurrentReceptionist()`: only a signed-in receptionist gets through.
- `walk-in.controller.ts`: `POST /auth/walk-in-patients` (KAN-42): 201 when created, 200 when the phone already belongs to a patient.
- `dto/walk-in.dto.ts`: the walk-in body (name, phone).
- `dto/staff.dto.ts`: the staff list query, the new-staff body and the roles body.

- `patient.guard.ts`: validates the bearer session and patient account type before input validation, ignores identity headers and audits wrong-role access. `@CurrentPatient()` supplies the session to the profile controller.
- `profile.controller.ts`: patient-only `GET/PUT /auth/me/profile` and `POST /auth/me/phone-change/request` and `/confirm` (KAN-24). Profile and code responses use private/no-store caching.
- `profile.service.ts`: reads/replaces only the signed-in patient's name and emergency contact. Rechecks the session after acquiring the account lock; phone changes apply only after a code bound to that patient and new number is verified. Profile/phone mutations and audit entries commit together. Uses recovery's public challenge service, never sends codes or contacts to the audit log.
- `dto/profile.dto.ts`: full profile replacement: a 2–100 character name plus an explicit emergency contact (name and Egyptian mobile number) or null; extra fields are refused.

- `dependents.controller.ts`: patient-session-only `GET/POST /auth/me/dependents`, private/no-store responses, and the inline name/relationship DTO. No existing-account, caregiver or credential selectors are accepted.
- `dependents.service.ts`: new managed account + single-caregiver link + audit in one transaction. Revalidates the session under the caregiver account lock, creates an unknown password and no login identifiers, and returns only profile fields. Lists only the caregiver's profiles; unexpected errors are redacted through the shared account-operation helper. Real database tests: `test/dependents.e2e-spec.ts`.
