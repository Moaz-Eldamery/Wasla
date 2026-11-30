-- KAN-51: versioned plain-language explanations of lab results. Rows are
-- never deleted; the patient sees only the newest APPROVED version once the
-- test is RELEASED. wasla_core gets read/write through init.sh's defaults.

-- CreateEnum
CREATE TYPE "core"."ExplanationStatus" AS ENUM ('DRAFT', 'APPROVED', 'REJECTED');

-- CreateEnum
CREATE TYPE "core"."ExplanationSource" AS ENUM ('AI', 'DOCTOR');

-- CreateTable
CREATE TABLE "core"."result_explanations" (
    "id" UUID NOT NULL,
    "test_order_id" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "status" "core"."ExplanationStatus" NOT NULL DEFAULT 'DRAFT',
    "source" "core"."ExplanationSource" NOT NULL,
    "text_en" TEXT NOT NULL,
    "text_ar" TEXT NOT NULL,
    "flagged_numbers" JSONB NOT NULL DEFAULT '[]',
    "created_by_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "reviewed_by_id" UUID,
    "reviewed_at" TIMESTAMPTZ(3),

    CONSTRAINT "result_explanations_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "result_explanations_test_order_id_version_key" ON "core"."result_explanations"("test_order_id", "version");

-- AddForeignKey
ALTER TABLE "core"."result_explanations" ADD CONSTRAINT "result_explanations_test_order_id_fkey" FOREIGN KEY ("test_order_id") REFERENCES "core"."test_orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "core"."result_explanations" ADD CONSTRAINT "result_explanations_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "auth"."accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "core"."result_explanations" ADD CONSTRAINT "result_explanations_reviewed_by_id_fkey" FOREIGN KEY ("reviewed_by_id") REFERENCES "auth"."accounts"("id") ON DELETE SET NULL ON UPDATE CASCADE;

