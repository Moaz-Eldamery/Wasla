-- KAN-24 already added target_phone; this migration adds the lookup index and
-- constrains which OTP purpose may carry a destination.
CREATE INDEX IF NOT EXISTS otp_codes_purpose_target_phone_created_at_idx
  ON auth.otp_codes(purpose, target_phone, created_at);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conrelid = 'auth.otp_codes'::regclass
      AND conname = 'otp_codes_phone_change_target'
  ) THEN
    ALTER TABLE auth.otp_codes
      ADD CONSTRAINT otp_codes_phone_change_target
      CHECK ((purpose = 'PHONE_CHANGE') = (target_phone IS NOT NULL));
  END IF;
END
$$;
