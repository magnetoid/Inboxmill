ALTER TABLE "ad_audience_members" ADD COLUMN "request_id" text;--> statement-breakpoint
ALTER TABLE "ad_audience_members" ADD COLUMN "removing" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "ad_audience_members" ADD COLUMN "sent_at" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
CREATE INDEX "ad_audience_members_request" ON "ad_audience_members" USING btree ("audience_id","request_id");