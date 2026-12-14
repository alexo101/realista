ALTER TABLE "properties" ALTER COLUMN "title" DROP NOT NULL;
ALTER TABLE "properties" ALTER COLUMN "description" DROP NOT NULL;
ALTER TABLE "properties" ALTER COLUMN "operation_type" DROP NOT NULL;
ALTER TABLE "properties" ALTER COLUMN "price" DROP NOT NULL;

ALTER TABLE "properties" ADD COLUMN "parent_property_uuid" uuid;
ALTER TABLE "properties" ADD COLUMN "number_of_floors" integer;
ALTER TABLE "properties" ADD COLUMN "additional_information" text;

ALTER TABLE "properties"
  ADD CONSTRAINT "properties_parent_property_uuid_fkey"
  FOREIGN KEY ("parent_property_uuid") REFERENCES "properties"("uuid") ON DELETE RESTRICT;

ALTER TABLE "properties"
  ADD CONSTRAINT "properties_parent_not_self"
  CHECK ("parent_property_uuid" IS NULL OR "parent_property_uuid" <> "uuid");

CREATE INDEX "properties_parent_property_uuid_idx" ON "properties" ("parent_property_uuid");

CREATE UNIQUE INDEX "properties_parent_reference_unique"
  ON "properties" ("parent_property_uuid", "reference")
  WHERE "parent_property_uuid" IS NOT NULL AND "reference" IS NOT NULL;

CREATE UNIQUE INDEX "properties_parent_unit_position_unique"
  ON "properties" ("parent_property_uuid", "planta", "puerta")
  WHERE "parent_property_uuid" IS NOT NULL AND "planta" IS NOT NULL AND "puerta" IS NOT NULL;
