-- KAN-56: the lab flags a critical result as urgent when uploading it, with a reason.

-- AlterTable
ALTER TABLE "core"."test_orders" ADD COLUMN "urgent" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN "urgent_reason" TEXT;
