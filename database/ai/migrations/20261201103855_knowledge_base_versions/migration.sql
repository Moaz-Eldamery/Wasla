-- Admin-editable knowledge base: the database is now the source of truth (the
-- repo file only seeds entries that don't exist yet). Every change is a version;
-- referral entries wait for a doctor's review, other changes are published at
-- once. `published_version` is the version the chatbot uses; NULL means the
-- entry has never been approved and is never retrieved.

ALTER TABLE "public"."knowledge_base_entries" ADD COLUMN "published_version" INTEGER;
UPDATE "public"."knowledge_base_entries" SET "published_version" = 1;

CREATE TABLE "public"."knowledge_base_versions" (
    "id" UUID NOT NULL,
    "entry_id" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "category" VARCHAR(64) NOT NULL,
    "title_en" TEXT NOT NULL,
    "title_ar" TEXT NOT NULL,
    "content_en" TEXT NOT NULL,
    "content_ar" TEXT NOT NULL,
    "status" VARCHAR(16) NOT NULL,
    "changed_by" UUID,
    "changed_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "reviewed_by" UUID,
    "reviewed_at" TIMESTAMPTZ(3),
    "review_comment" TEXT,

    CONSTRAINT "knowledge_base_versions_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "knowledge_base_versions_status_check"
      CHECK ("status" IN ('PUBLISHED', 'PENDING_REVIEW', 'REJECTED', 'SUPERSEDED'))
);

CREATE UNIQUE INDEX "knowledge_base_versions_entry_id_version_key"
  ON "public"."knowledge_base_versions"("entry_id", "version");
CREATE INDEX "knowledge_base_versions_status_idx"
  ON "public"."knowledge_base_versions"("status");

ALTER TABLE "public"."knowledge_base_versions"
  ADD CONSTRAINT "knowledge_base_versions_entry_id_fkey" FOREIGN KEY ("entry_id")
  REFERENCES "public"."knowledge_base_entries"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Every existing entry (seeded from the file) starts with a published version 1.
INSERT INTO "public"."knowledge_base_versions"
  ("id", "entry_id", "version", "category", "title_en", "title_ar", "content_en",
   "content_ar", "status", "changed_at")
SELECT gen_random_uuid(), "id", 1, "category", "title_en", "title_ar", "content_en",
  "content_ar", 'PUBLISHED', "created_at"
FROM "public"."knowledge_base_entries";

-- Runtime access for this table only (see database/ai/README.md). Versions are
-- never deleted; a review only changes a version's status.
GRANT SELECT, INSERT, UPDATE ON TABLE "public"."knowledge_base_versions" TO wasla_ai;
