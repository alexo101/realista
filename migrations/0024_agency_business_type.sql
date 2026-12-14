ALTER TABLE "agencies" ADD COLUMN "business_type" text;
ALTER TABLE "agencies" ADD CONSTRAINT "agencies_business_type_check"
  CHECK (
    "business_type" IS NULL
    OR "business_type" IN (
      'real_estate_agency_and_management',
      'property_developer_and_building_contractor',
      'social_landlord'
    )
  );
