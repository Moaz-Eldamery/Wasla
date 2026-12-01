-- KAN-61: generic opt-in push with session-bound destinations and durable delivery.
ALTER TYPE core."NotificationKind" ADD VALUE 'APPOINTMENT_REMINDER';
ALTER TABLE core.notifications ADD COLUMN reminder_starts_at timestamptz(3);
CREATE INDEX notifications_appointment_id_reminder_starts_at_idx ON core.notifications(appointment_id, reminder_starts_at);
CREATE TABLE core.push_devices (
 id uuid PRIMARY KEY, patient_id uuid NOT NULL REFERENCES auth.accounts(id) ON DELETE RESTRICT ON UPDATE CASCADE,
 session_id uuid NOT NULL REFERENCES auth.sessions(id) ON DELETE CASCADE ON UPDATE CASCADE,
 token text NOT NULL UNIQUE CHECK (token ~ '^(ExponentPushToken|ExpoPushToken)\[[A-Za-z0-9_-]+\]$' AND length(token) <= 256),
 language text NOT NULL CHECK (language IN ('ar','en')), enabled boolean NOT NULL DEFAULT true,
 expires_at timestamptz(3) NOT NULL, created_at timestamptz(3) NOT NULL DEFAULT now()
);
CREATE INDEX push_devices_patient_id_enabled_idx ON core.push_devices(patient_id, enabled);
CREATE INDEX push_devices_session_id_idx ON core.push_devices(session_id);
-- Auth alone associates tokens with validated sessions. Core only disables invalid destinations.
REVOKE INSERT, DELETE, TRUNCATE, UPDATE ON core.push_devices FROM wasla_core;
GRANT UPDATE (enabled) ON core.push_devices TO wasla_core;
GRANT SELECT, INSERT, UPDATE ON core.push_devices TO wasla_auth;
CREATE FUNCTION core.bind_push_session() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NOT EXISTS (SELECT 1 FROM auth.sessions s JOIN auth.accounts a ON a.id = s.account_id
 WHERE s.id = NEW.session_id AND s.account_id = NEW.patient_id AND s.revoked_at IS NULL
 AND s.expires_at = NEW.expires_at AND s.expires_at > now() AND a.active AND a.type = 'PATIENT' AND NOT a.managed_only FOR SHARE OF s)
 THEN RAISE EXCEPTION 'Invalid push session' USING ERRCODE = '23514'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER push_session_binding BEFORE INSERT OR UPDATE OF patient_id, session_id, expires_at
 ON core.push_devices FOR EACH ROW EXECUTE FUNCTION core.bind_push_session();
CREATE TABLE core.push_deliveries (
 id uuid PRIMARY KEY, notification_id uuid NOT NULL REFERENCES core.notifications(id) ON DELETE RESTRICT ON UPDATE CASCADE,
 device_id uuid NOT NULL REFERENCES core.push_devices(id) ON DELETE CASCADE ON UPDATE CASCADE,
 session_id uuid NOT NULL, status text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','RECEIPT','SENT','FAILED','SKIPPED')),
 attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0), retry_at timestamptz(3) NOT NULL DEFAULT now(),
 locked_until timestamptz(3), claim_id uuid, ticket_id text, created_at timestamptz(3) NOT NULL DEFAULT now(),
 UNIQUE(notification_id, device_id)
);
CREATE INDEX push_deliveries_status_retry_at_idx ON core.push_deliveries(status, retry_at);
-- Revocation disables destinations atomically, including password recovery and admin revocation.
CREATE FUNCTION core.revoke_session_push() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
BEGIN
 IF NEW.revoked_at IS NOT NULL THEN UPDATE core.push_devices SET enabled = false WHERE session_id = NEW.id; END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION core.revoke_session_push() FROM PUBLIC;
CREATE TRIGGER revoke_session_push AFTER UPDATE OF revoked_at ON auth.sessions
 FOR EACH ROW EXECUTE FUNCTION core.revoke_session_push();
