-- KAN-28 / KAN-25: staff block and cancel slots with a reason.
-- KAN-43 / KAN-40: a doctor's follow-up request, pending until the patient books it.

-- AlterTable
ALTER TABLE "core"."slots" ADD COLUMN "status_reason" TEXT;

-- CreateTable
CREATE TABLE "core"."follow_up_requests" (
    "id" UUID NOT NULL,
    "appointment_id" UUID NOT NULL,
    "patient_id" UUID NOT NULL,
    "doctor_id" UUID NOT NULL,
    "due_on" DATE NOT NULL,
    "note" TEXT,
    "booked_appointment_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "follow_up_requests_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "follow_up_requests_appointment_id_key" ON "core"."follow_up_requests"("appointment_id");

-- CreateIndex
CREATE UNIQUE INDEX "follow_up_requests_booked_appointment_id_key" ON "core"."follow_up_requests"("booked_appointment_id");

-- CreateIndex
CREATE INDEX "follow_up_requests_doctor_id_booked_appointment_id_idx" ON "core"."follow_up_requests"("doctor_id", "booked_appointment_id");

-- CreateIndex
CREATE INDEX "follow_up_requests_patient_id_doctor_id_idx" ON "core"."follow_up_requests"("patient_id", "doctor_id");

-- AddForeignKey
ALTER TABLE "core"."follow_up_requests" ADD CONSTRAINT "follow_up_requests_appointment_id_fkey" FOREIGN KEY ("appointment_id") REFERENCES "core"."appointments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "core"."follow_up_requests" ADD CONSTRAINT "follow_up_requests_booked_appointment_id_fkey" FOREIGN KEY ("booked_appointment_id") REFERENCES "core"."appointments"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "core"."follow_up_requests" ADD CONSTRAINT "follow_up_requests_patient_id_fkey" FOREIGN KEY ("patient_id") REFERENCES "auth"."accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "core"."follow_up_requests" ADD CONSTRAINT "follow_up_requests_doctor_id_fkey" FOREIGN KEY ("doctor_id") REFERENCES "auth"."accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Hand-written: a slot's reason is set exactly when staff took it off booking.
ALTER TABLE "core"."slots"
  ADD CONSTRAINT "slots_status_reason" CHECK (("status" = 'OPEN') = ("status_reason" IS NULL));
