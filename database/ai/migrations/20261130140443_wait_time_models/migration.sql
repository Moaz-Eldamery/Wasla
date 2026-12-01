-- KAN-47/48: wait-time model versions. Training runs only add rows, so the
-- runtime role may read and insert, never update or delete.

-- CreateTable
CREATE TABLE "public"."wait_time_models" (
    "version" INTEGER NOT NULL,
    "algorithm" VARCHAR(64) NOT NULL,
    "features" JSONB NOT NULL,
    "coefficients" JSONB NOT NULL,
    "training_visits" INTEGER NOT NULL,
    "test_visits" INTEGER NOT NULL,
    "mae_model" DOUBLE PRECISION NOT NULL,
    "mae_simple" DOUBLE PRECISION NOT NULL,
    "enabled" BOOLEAN NOT NULL,
    "data_source" VARCHAR(64) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "wait_time_models_pkey" PRIMARY KEY ("version")
);


-- Runtime access for this table only (see database/ai/README.md).
GRANT SELECT, INSERT ON TABLE "public"."wait_time_models" TO wasla_ai;
