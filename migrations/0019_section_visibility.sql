ALTER TABLE "agencies"
  ADD COLUMN IF NOT EXISTS "section_visibility" jsonb NOT NULL DEFAULT '{}'::jsonb;
--> statement-breakpoint
ALTER TABLE "agents"
  ADD COLUMN IF NOT EXISTS "section_visibility" jsonb NOT NULL DEFAULT '{}'::jsonb;
