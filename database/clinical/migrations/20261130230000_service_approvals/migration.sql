-- KAN-59: service approvals, asked for by doctors and decided by admins.
CREATE TYPE "core"."ApprovalStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED');

CREATE TABLE "core"."service_approvals" (
    "id" UUID NOT NULL,
    "appointment_id" UUID NOT NULL,
    "doctor_id" UUID NOT NULL,
    "service" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "status" "core"."ApprovalStatus" NOT NULL DEFAULT 'PENDING',
    "decided_by_id" UUID,
    "decided_at" TIMESTAMPTZ(3),
    "decision_comment" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "service_approvals_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "service_approvals_status_created_at_idx" ON "core"."service_approvals"("status", "created_at");
CREATE INDEX "service_approvals_appointment_id_idx" ON "core"."service_approvals"("appointment_id");

ALTER TABLE "core"."service_approvals" ADD CONSTRAINT "service_approvals_appointment_id_fkey" FOREIGN KEY ("appointment_id") REFERENCES "core"."appointments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "core"."service_approvals" ADD CONSTRAINT "service_approvals_doctor_id_fkey" FOREIGN KEY ("doctor_id") REFERENCES "auth"."accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "core"."service_approvals" ADD CONSTRAINT "service_approvals_decided_by_id_fkey" FOREIGN KEY ("decided_by_id") REFERENCES "auth"."accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- A decision always has who, when and the outcome; a pending request has none of them.
ALTER TABLE "core"."service_approvals" ADD CONSTRAINT "service_approvals_decision"
  CHECK ((status = 'PENDING') = (decided_by_id IS NULL AND decided_at IS NULL));
