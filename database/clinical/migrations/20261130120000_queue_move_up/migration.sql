-- KAN-55: a receptionist moves a waiting patient to the front of their doctor's line, with a reason.

-- AlterTable
ALTER TABLE "core"."appointments" ADD COLUMN "moved_up_at" TIMESTAMPTZ(3),
ADD COLUMN "move_up_reason" TEXT;
