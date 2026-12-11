CREATE TABLE "ad_audience_members" (
	"audience_id" uuid NOT NULL,
	"hash" text NOT NULL,
	CONSTRAINT "ad_audience_members_audience_id_hash_pk" PRIMARY KEY("audience_id","hash")
);
--> statement-breakpoint
CREATE TABLE "ad_audiences" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"platform" text NOT NULL,
	"name" text NOT NULL,
	"saved_filter_id" uuid,
	"filter" jsonb NOT NULL,
	"account" text NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"remote_id" text,
	"remote" jsonb,
	"synced_at" timestamp with time zone,
	"members" integer DEFAULT 0 NOT NULL,
	"added" integer DEFAULT 0 NOT NULL,
	"removed" integer DEFAULT 0 NOT NULL,
	"last_error" text,
	"confirmed_at" timestamp with time zone,
	"created_by_key_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "ad_audience_members" ADD CONSTRAINT "ad_audience_members_audience_id_ad_audiences_id_fk" FOREIGN KEY ("audience_id") REFERENCES "public"."ad_audiences"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ad_audiences" ADD CONSTRAINT "ad_audiences_saved_filter_id_saved_filters_id_fk" FOREIGN KEY ("saved_filter_id") REFERENCES "public"."saved_filters"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ad_audiences_status" ON "ad_audiences" USING btree ("status");