-- KAN-58: internal referrals to another clinical department.
CREATE TABLE "core"."referrals" (
    "id" UUID NOT NULL,
    "appointment_id" UUID NOT NULL,
    "patient_id" UUID NOT NULL,
    "doctor_id" UUID NOT NULL,
    "department_id" UUID NOT NULL,
    "reason" TEXT NOT NULL,
    "booked_appointment_id" UUID,
    "cancelled_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "referrals_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "referrals_booked_appointment_id_key" ON "core"."referrals"("booked_appointment_id");
CREATE INDEX "referrals_department_id_cancelled_at_booked_appointment_id_idx" ON "core"."referrals"("department_id", "cancelled_at", "booked_appointment_id");
CREATE INDEX "referrals_appointment_id_idx" ON "core"."referrals"("appointment_id");

ALTER TABLE "core"."referrals" ADD CONSTRAINT "referrals_appointment_id_fkey" FOREIGN KEY ("appointment_id") REFERENCES "core"."appointments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "core"."referrals" ADD CONSTRAINT "referrals_booked_appointment_id_fkey" FOREIGN KEY ("booked_appointment_id") REFERENCES "core"."appointments"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "core"."referrals" ADD CONSTRAINT "referrals_patient_id_fkey" FOREIGN KEY ("patient_id") REFERENCES "auth"."accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "core"."referrals" ADD CONSTRAINT "referrals_doctor_id_fkey" FOREIGN KEY ("doctor_id") REFERENCES "auth"."accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "core"."referrals" ADD CONSTRAINT "referrals_department_id_fkey" FOREIGN KEY ("department_id") REFERENCES "core"."departments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
