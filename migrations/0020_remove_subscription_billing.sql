ALTER TABLE IF EXISTS "networks"
  DROP COLUMN IF EXISTS "billing_mode",
  DROP COLUMN IF EXISTS "subscription_plan",
  DROP COLUMN IF EXISTS "is_yearly_billing",
  DROP COLUMN IF EXISTS "agencies_limit",
  DROP COLUMN IF EXISTS "total_seats_limit",
  DROP COLUMN IF EXISTS "total_active_properties_limit",
  DROP COLUMN IF EXISTS "stripe_customer_id",
  DROP COLUMN IF EXISTS "stripe_subscription_id";
--> statement-breakpoint

ALTER TABLE IF EXISTS "agencies"
  DROP COLUMN IF EXISTS "subscription_plan",
  DROP COLUMN IF EXISTS "is_yearly_billing",
  DROP COLUMN IF EXISTS "seats_limit",
  DROP COLUMN IF EXISTS "active_properties_limit",
  DROP COLUMN IF EXISTS "paused_subscription_plan",
  DROP COLUMN IF EXISTS "paused_is_yearly_billing",
  DROP COLUMN IF EXISTS "paused_at",
  DROP COLUMN IF EXISTS "stripe_customer_id",
  DROP COLUMN IF EXISTS "stripe_subscription_id",
  DROP COLUMN IF EXISTS "subscription_start_date";
--> statement-breakpoint

ALTER TABLE IF EXISTS "agents"
  DROP COLUMN IF EXISTS "subscription_plan",
  DROP COLUMN IF EXISTS "is_yearly_billing",
  DROP COLUMN IF EXISTS "paused_subscription_plan",
  DROP COLUMN IF EXISTS "paused_is_yearly_billing",
  DROP COLUMN IF EXISTS "paused_at",
  DROP COLUMN IF EXISTS "stripe_customer_id",
  DROP COLUMN IF EXISTS "stripe_subscription_id",
  DROP COLUMN IF EXISTS "subscription_start_date";
--> statement-breakpoint

DROP TABLE IF EXISTS "subscription_events";
