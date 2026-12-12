CREATE TABLE "test_sends" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"campaign_id" uuid NOT NULL,
	"sent_to" text NOT NULL,
	"variant" text,
	"ok" boolean NOT NULL,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "contacts" ADD COLUMN "quiet_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "send_id" uuid;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "credited_by" text;--> statement-breakpoint
ALTER TABLE "test_sends" ADD CONSTRAINT "test_sends_campaign_id_campaigns_id_fk" FOREIGN KEY ("campaign_id") REFERENCES "public"."campaigns"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "test_sends_campaign" ON "test_sends" USING btree ("campaign_id","created_at");--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_send_id_sends_id_fk" FOREIGN KEY ("send_id") REFERENCES "public"."sends"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "orders_send" ON "orders" USING btree ("send_id");--> statement-breakpoint
-- Orders credited before: the last click in the 5 days before the order, the rule until now.
UPDATE "orders" o SET "send_id" = (
  SELECT e."send_id" FROM "events" e JOIN "sends" s ON s."id" = e."send_id"
  WHERE s."contact_id" = o."contact_id" AND e."campaign_id" = o."campaign_id" AND e."kind" = 'click'
    AND e."created_at" <= o."placed_at" AND e."created_at" > o."placed_at" - interval '5 days'
  ORDER BY e."created_at" DESC LIMIT 1), "credited_by" = 'click'
WHERE o."campaign_id" IS NOT NULL;
