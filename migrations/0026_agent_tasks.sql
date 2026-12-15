CREATE TABLE "agent_tasks" (
  "id" serial PRIMARY KEY,
  "agent_id" integer NOT NULL REFERENCES "agents"("id") ON DELETE CASCADE,
  "agency_id" integer REFERENCES "agencies"("id") ON DELETE SET NULL,
  "name" text NOT NULL,
  "notes" text,
  "due_date" text NOT NULL,
  "due_time" text NOT NULL,
  "status" text NOT NULL DEFAULT 'todo',
  "priority" text,
  "client_id" integer REFERENCES "clients"("id") ON DELETE SET NULL,
  "property_uuid" uuid REFERENCES "properties"("uuid") ON DELETE SET NULL,
  "created_at" timestamp NOT NULL DEFAULT now(),
  "updated_at" timestamp NOT NULL DEFAULT now(),
  "completed_at" timestamp,
  CONSTRAINT "agent_tasks_status_check" CHECK ("status" IN ('todo', 'in_progress', 'completed')),
  CONSTRAINT "agent_tasks_priority_check" CHECK ("priority" IS NULL OR "priority" IN ('low', 'medium', 'high')),
  CONSTRAINT "agent_tasks_due_date_check" CHECK ("due_date" ~ '^\d{4}-\d{2}-\d{2}$'),
  CONSTRAINT "agent_tasks_due_time_check" CHECK ("due_time" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  CONSTRAINT "agent_tasks_name_check" CHECK (char_length(btrim("name")) > 0 AND char_length("name") <= 200)
);

CREATE INDEX "agent_tasks_agent_deadline_idx" ON "agent_tasks" ("agent_id", "due_date", "due_time");
CREATE INDEX "agent_tasks_agent_status_idx" ON "agent_tasks" ("agent_id", "status");
CREATE INDEX "agent_tasks_agent_client_idx" ON "agent_tasks" ("agent_id", "client_id");
CREATE INDEX "agent_tasks_agent_property_idx" ON "agent_tasks" ("agent_id", "property_uuid");
