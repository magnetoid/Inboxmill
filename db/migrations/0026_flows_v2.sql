ALTER TYPE "public"."site_event_kind" ADD VALUE 'add_to_cart';--> statement-breakpoint
ALTER TYPE "public"."site_event_kind" ADD VALUE 'checkout';--> statement-breakpoint
DROP INDEX "flow_runs_once";--> statement-breakpoint
DROP INDEX "sends_campaign_email";--> statement-breakpoint
ALTER TABLE "campaigns" ADD COLUMN "coupon" jsonb;--> statement-breakpoint
ALTER TABLE "campaigns" ADD COLUMN "coupon_code" text;--> statement-breakpoint
ALTER TABLE "campaigns" ADD COLUMN "coupon_made_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "flow_runs" ADD COLUMN "step_id" text;--> statement-breakpoint
ALTER TABLE "flow_runs" ADD COLUMN "entry_key" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "sends" ADD COLUMN "entry_key" text DEFAULT '' NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "flow_runs_entry" ON "flow_runs" USING btree ("flow_id","contact_id","entry_key");--> statement-breakpoint
CREATE UNIQUE INDEX "flow_runs_one_waiting" ON "flow_runs" USING btree ("flow_id","contact_id") WHERE status = 'waiting';--> statement-breakpoint
CREATE UNIQUE INDEX "sends_campaign_email_entry" ON "sends" USING btree ("campaign_id","email","entry_key");