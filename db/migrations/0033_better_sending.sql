ALTER TABLE "campaigns" ADD COLUMN "send_time" text DEFAULT 'once' NOT NULL;--> statement-breakpoint
ALTER TABLE "campaigns" ADD COLUMN "send_hour" integer DEFAULT 10 NOT NULL;--> statement-breakpoint
ALTER TABLE "campaigns" ADD COLUMN "ignore_limit" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "campaigns" ADD COLUMN "resend_of" uuid;--> statement-breakpoint
ALTER TABLE "contacts" ADD COLUMN "time_zone" text;--> statement-breakpoint
CREATE INDEX "sends_handed_at" ON "sends" USING btree ("handed_at");