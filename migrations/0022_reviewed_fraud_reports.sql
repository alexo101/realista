ALTER TABLE "properties"
  ADD COLUMN IF NOT EXISTS "fraud_reviewed_count" integer NOT NULL DEFAULT 0;
