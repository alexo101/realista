LOCK TABLE "client_favorite_agents", "client_favorite_agencies", "client_favorite_properties" IN SHARE ROW EXCLUSIVE MODE;
--> statement-breakpoint
DELETE FROM "client_favorite_agents" AS duplicate USING "client_favorite_agents" AS original
WHERE duplicate.client_id = original.client_id AND duplicate.agent_id = original.agent_id AND duplicate.id > original.id;
--> statement-breakpoint
CREATE UNIQUE INDEX "client_favorite_agents_pair_idx" ON "client_favorite_agents" ("client_id", "agent_id");
--> statement-breakpoint
DELETE FROM "client_favorite_agencies" AS duplicate USING "client_favorite_agencies" AS original
WHERE duplicate.client_id = original.client_id AND duplicate.agency_id = original.agency_id AND duplicate.id > original.id;
--> statement-breakpoint
CREATE UNIQUE INDEX "client_favorite_agencies_pair_idx" ON "client_favorite_agencies" ("client_id", "agency_id");
--> statement-breakpoint
DELETE FROM "client_favorite_properties" AS duplicate USING "client_favorite_properties" AS original
WHERE duplicate.client_id = original.client_id AND duplicate.property_uuid = original.property_uuid AND duplicate.id > original.id;
--> statement-breakpoint
CREATE UNIQUE INDEX "client_favorite_properties_pair_idx" ON "client_favorite_properties" ("client_id", "property_uuid");
