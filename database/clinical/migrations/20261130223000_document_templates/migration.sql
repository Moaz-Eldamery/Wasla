-- KAN-57: prescription, medical report and sick note templates, and issued documents.
CREATE TYPE "core"."DocumentKind" AS ENUM ('PRESCRIPTION', 'MEDICAL_REPORT', 'SICK_NOTE');

CREATE TABLE "core"."document_templates" (
    "id" UUID NOT NULL,
    "doctor_id" UUID NOT NULL,
    "kind" "core"."DocumentKind" NOT NULL,
    "title" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "document_templates_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "core"."issued_documents" (
    "id" UUID NOT NULL,
    "appointment_id" UUID NOT NULL,
    "kind" "core"."DocumentKind" NOT NULL,
    "title" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "template_id" UUID,
    "issued_by_id" UUID NOT NULL,
    "issued_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "issued_documents_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "document_templates_doctor_id_kind_idx" ON "core"."document_templates"("doctor_id", "kind");
CREATE INDEX "issued_documents_appointment_id_issued_at_idx" ON "core"."issued_documents"("appointment_id", "issued_at");

ALTER TABLE "core"."document_templates" ADD CONSTRAINT "document_templates_doctor_id_fkey" FOREIGN KEY ("doctor_id") REFERENCES "auth"."accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "core"."issued_documents" ADD CONSTRAINT "issued_documents_appointment_id_fkey" FOREIGN KEY ("appointment_id") REFERENCES "core"."appointments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "core"."issued_documents" ADD CONSTRAINT "issued_documents_template_id_fkey" FOREIGN KEY ("template_id") REFERENCES "core"."document_templates"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "core"."issued_documents" ADD CONSTRAINT "issued_documents_issued_by_id_fkey" FOREIGN KEY ("issued_by_id") REFERENCES "auth"."accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Issued documents are never changed or removed, only added (business.md, KAN-57).
REVOKE UPDATE, DELETE ON "core"."issued_documents" FROM wasla_core;
