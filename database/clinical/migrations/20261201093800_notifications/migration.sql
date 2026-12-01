-- KAN-38: durable, patient-owned in-app notifications. No public-channel content.
CREATE TYPE core."NotificationKind" AS ENUM (
  'BOOKING_CONFIRMED', 'APPOINTMENT_CANCELLED', 'RESULT_READY', 'TURN_CLOSE'
);

CREATE TABLE core.notifications (
  id UUID NOT NULL,
  patient_id UUID NOT NULL,
  appointment_id UUID NOT NULL,
  test_id UUID,
  kind core."NotificationKind" NOT NULL,
  title_ar TEXT NOT NULL,
  title_en TEXT NOT NULL,
  body_ar TEXT NOT NULL,
  body_en TEXT NOT NULL,
  dedupe_key TEXT,
  created_at TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  read_at TIMESTAMPTZ(3),
  CONSTRAINT notifications_pkey PRIMARY KEY (id),
  CONSTRAINT notifications_patient_id_fkey FOREIGN KEY (patient_id)
    REFERENCES auth.accounts(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT notifications_appointment_id_fkey FOREIGN KEY (appointment_id)
    REFERENCES core.appointments(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT notifications_test_id_fkey FOREIGN KEY (test_id)
    REFERENCES core.test_orders(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT notifications_result_test CHECK ((kind = 'RESULT_READY') = (test_id IS NOT NULL))
);
CREATE UNIQUE INDEX notifications_dedupe_key_key ON core.notifications(dedupe_key);
CREATE INDEX notifications_patient_id_created_at_id_idx
  ON core.notifications(patient_id, created_at DESC, id DESC);
GRANT SELECT, INSERT, UPDATE ON core.notifications TO wasla_core;
