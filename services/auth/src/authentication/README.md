# Authentication

Logging in and out: login, purpose-bound OTP codes and the simulated SMS provider, sessions (Postgres, `auth.sessions`), logout, password recovery, lockout, and rate limits for login and OTP.

## Files

- `authentication.module.ts`: the module. Exports `OtpService`, `SessionService`, `RecoveryService` and `RateLimitService` to identity and authorization.
- `authentication.controller.ts`: `POST /auth/login` (patients, phone), `/auth/staff/login` (staff, work email), `/auth/logout`, `/auth/verify-phone`, `/auth/resend-code`, `GET /auth/me`.
- `authentication.service.ts`: the two logins, each accepting only its own kind of account (same answer for every failure, all audited), logout, the current user, phone verification and resending codes. Login failures persist a per-identifier cooldown; account locks serialize login with recovery so an old password cannot create a surviving session after reset. Session creation and the success audit commit together. Test: `authentication.service.spec.ts`.
- `session.service.ts`: creates, checks and ends sessions (7 days; only the token's hash is stored), and `bearerToken()`. Creation and validation accept a transaction client; `revokeAll()` ends every live device session in a password-reset transaction. Test: `session.service.spec.ts`.
- KAN-53 validation also rejects managed-only profiles, even if a session row exists. The internal flag is removed before returning a public session user.
- `otp.service.ts`: 6-digit codes and the simulated SMS (logged and returned to the app): 10 minutes, 5 wrong guesses, 3 per hour. Test: `otp.service.spec.ts`.
- `password.ts`: argon2id hashing and checking.
- `dto/authentication.dto.ts`: request bodies, the phone format and the staff email.

- `recovery.controller.ts`: public patient `POST /auth/password-reset/request` and `/confirm` (KAN-24), with no-store responses.
- `recovery.service.ts`: phone-bound, purpose-specific recovery/change challenges (10 minutes, 5 guesses); reset changes the password, consumes challenges, revokes sessions and audits atomically. Invalid guesses commit their counters before returning an error. Unknown/ineligible reset requests return a simulated decoy code. `accountOperation()` redacts unexpected database errors. Also exposes the challenge/locking operations used by patient phone changes.
- `rate-limit.service.ts`: persistent Postgres counters keyed by a hash of scope and identifier, serialized by advisory locks. Recent timestamps enforce rolling windows: five failed logins in 15 minutes cause a 15-minute cooldown; code sends allow three per phone per hour (and three per requesting patient for phone changes). Expiring the oldest attempt preserves the remaining recent attempts.
- `dto/recovery.dto.ts`: reset-phone, reset-confirmation and phone-change confirmation validation.

Password reset is handled by `RecoveryController` and `RecoveryService`; the patient app uses the existing purpose-bound, rate-limited flow. A real SMS delivery provider is still required for patients to receive codes.
