-- KAN-24: patient recovery, profile contacts and persistent request limits.
ALTER TYPE auth."OtpPurpose" ADD VALUE 'PASSWORD_RESET';
ALTER TYPE auth."OtpPurpose" ADD VALUE 'PHONE_CHANGE';

ALTER TABLE auth.accounts
  ADD COLUMN emergency_contact_name TEXT,
  ADD COLUMN emergency_contact_phone TEXT,
  ADD CONSTRAINT accounts_emergency_contact_pair CHECK (
    (emergency_contact_name IS NULL AND emergency_contact_phone IS NULL)
    OR (emergency_contact_name IS NOT NULL AND emergency_contact_phone IS NOT NULL
      AND length(btrim(emergency_contact_name)) > 0
      AND emergency_contact_phone ~ '^\+201[0-9]{9}$')
  );

ALTER TABLE auth.otp_codes ADD COLUMN target_phone TEXT;

CREATE TABLE auth.rate_limits (
  key_hash TEXT PRIMARY KEY,
  window_started_at TIMESTAMPTZ(3) NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  attempted_at TIMESTAMPTZ(3)[] NOT NULL DEFAULT ARRAY[]::TIMESTAMPTZ(3)[],
  blocked_until TIMESTAMPTZ(3),
  CONSTRAINT rate_limits_key_hash CHECK (key_hash ~ '^[0-9a-f]{64}$')
);
-- Existing default privileges give wasla_auth access to new auth tables.
-- wasla_core receives no access to rate limits or the new contact columns.
