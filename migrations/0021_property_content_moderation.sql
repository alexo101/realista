ALTER TABLE "properties"
  ADD COLUMN IF NOT EXISTS "moderation_revision" uuid,
  ADD COLUMN IF NOT EXISTS "moderation_requested_active" boolean,
  ADD COLUMN IF NOT EXISTS "moderation_flagged_items" text[];
