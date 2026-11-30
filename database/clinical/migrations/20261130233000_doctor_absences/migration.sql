-- KAN-54: doctor absences, and moving bookings to another slot.
CREATE TABLE "core"."doctor_absences" (
    "id" UUID NOT NULL,
    "doctor_id" UUID NOT NULL,
    "from_day" DATE NOT NULL,
    "to_day" DATE NOT NULL,
    "reason" TEXT NOT NULL,
    "recorded_by_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "doctor_absences_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "doctor_absences_days" CHECK ("to_day" >= "from_day")
);

ALTER TABLE "core"."appointments" ADD COLUMN "rescheduled_at" TIMESTAMPTZ(3),
ADD COLUMN "reschedule_reason" TEXT;

CREATE INDEX "doctor_absences_doctor_id_to_day_idx" ON "core"."doctor_absences"("doctor_id", "to_day");

ALTER TABLE "core"."doctor_absences" ADD CONSTRAINT "doctor_absences_doctor_id_fkey" FOREIGN KEY ("doctor_id") REFERENCES "auth"."accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "core"."doctor_absences" ADD CONSTRAINT "doctor_absences_recorded_by_id_fkey" FOREIGN KEY ("recorded_by_id") REFERENCES "auth"."accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
