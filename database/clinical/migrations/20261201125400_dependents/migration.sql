-- KAN-53: new managed-only profiles; existing patient accounts cannot be linked.
ALTER TABLE auth.accounts ADD COLUMN managed_only BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE auth.accounts DROP CONSTRAINT accounts_login_identifier;
ALTER TABLE auth.accounts ADD CONSTRAINT accounts_login_identifier CHECK (
  (type = 'PATIENT' AND email IS NULL AND (phone IS NOT NULL OR managed_only))
  OR (type = 'STAFF' AND email IS NOT NULL)
), ADD CONSTRAINT accounts_managed_profile CHECK (
  NOT managed_only OR (type = 'PATIENT' AND phone IS NULL AND email IS NULL AND phone_verified_at IS NULL)
);

CREATE TABLE core.dependents (
  id UUID NOT NULL PRIMARY KEY REFERENCES auth.accounts(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  caregiver_id UUID NOT NULL REFERENCES auth.accounts(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  relationship TEXT NOT NULL,
  created_at TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT dependents_different_accounts CHECK (id <> caregiver_id),
  CONSTRAINT dependents_relationship CHECK (length(btrim(relationship)) BETWEEN 1 AND 100)
);
CREATE INDEX dependents_caregiver_id_created_at_id_idx ON core.dependents(caregiver_id, created_at, id);
CREATE FUNCTION core.check_dependent_profile() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM auth.accounts WHERE id = NEW.id AND type = 'PATIENT' AND managed_only AND active)
    OR NOT EXISTS (SELECT 1 FROM auth.accounts WHERE id = NEW.caregiver_id AND type = 'PATIENT' AND NOT managed_only AND active)
  THEN RAISE EXCEPTION 'Invalid managed profile ownership'; END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER dependents_profile_check BEFORE INSERT OR UPDATE ON core.dependents
  FOR EACH ROW EXECUTE FUNCTION core.check_dependent_profile();
GRANT SELECT, INSERT ON core.dependents TO wasla_auth;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON core.dependents FROM wasla_core;
