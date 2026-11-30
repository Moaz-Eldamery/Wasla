-- KAN-60: repeating series of follow-up visits.
CREATE TABLE "core"."appointment_series" (
    "id" UUID NOT NULL,
    "source_appointment_id" UUID NOT NULL,
    "patient_id" UUID NOT NULL,
    "doctor_id" UUID NOT NULL,
    "clinic_id" UUID NOT NULL,
    "every_weeks" INTEGER NOT NULL,
    "visits" INTEGER NOT NULL,
    "created_by_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "cancelled_at" TIMESTAMPTZ(3),
    "cancel_reason" TEXT,

    CONSTRAINT "appointment_series_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "appointment_series_every_weeks" CHECK ("every_weeks" BETWEEN 1 AND 52),
    CONSTRAINT "appointment_series_visits" CHECK ("visits" BETWEEN 2 AND 12)
);

ALTER TABLE "core"."appointments" ADD COLUMN "series_id" UUID;

CREATE INDEX "appointment_series_source_appointment_id_idx" ON "core"."appointment_series"("source_appointment_id");
CREATE INDEX "appointments_series_id_idx" ON "core"."appointments"("series_id");

ALTER TABLE "core"."appointments" ADD CONSTRAINT "appointments_series_id_fkey" FOREIGN KEY ("series_id") REFERENCES "core"."appointment_series"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "core"."appointment_series" ADD CONSTRAINT "appointment_series_source_appointment_id_fkey" FOREIGN KEY ("source_appointment_id") REFERENCES "core"."appointments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "core"."appointment_series" ADD CONSTRAINT "appointment_series_patient_id_fkey" FOREIGN KEY ("patient_id") REFERENCES "auth"."accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "core"."appointment_series" ADD CONSTRAINT "appointment_series_doctor_id_fkey" FOREIGN KEY ("doctor_id") REFERENCES "auth"."accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "core"."appointment_series" ADD CONSTRAINT "appointment_series_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "auth"."accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "core"."appointment_series" ADD CONSTRAINT "appointment_series_clinic_id_fkey" FOREIGN KEY ("clinic_id") REFERENCES "core"."clinics"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
