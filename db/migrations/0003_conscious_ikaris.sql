CREATE TYPE "public"."agent_access" AS ENUM('read', 'prepare');--> statement-breakpoint
ALTER TYPE "public"."campaign_status" ADD VALUE 'awaiting_approval';--> statement-breakpoint
CREATE TABLE "agent_actions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"key_id" uuid NOT NULL,
	"tool" text NOT NULL,
	"summary" text DEFAULT '' NOT NULL,
	"ok" boolean NOT NULL,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "agent_keys" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"prefix" text NOT NULL,
	"hash" text NOT NULL,
	"access" "agent_access" NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_used_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	CONSTRAINT "agent_keys_hash_unique" UNIQUE("hash")
);
--> statement-breakpoint
ALTER TABLE "campaigns" ADD COLUMN "requested_send_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "campaigns" ADD COLUMN "request_note" text;--> statement-breakpoint
ALTER TABLE "campaigns" ADD COLUMN "requested_by_key_id" uuid;--> statement-breakpoint
ALTER TABLE "campaigns" ADD COLUMN "requested_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "campaigns" ADD COLUMN "requested_recipients" integer;--> statement-breakpoint
ALTER TABLE "campaigns" ADD COLUMN "decline_reason" text;--> statement-breakpoint
ALTER TABLE "campaigns" ADD COLUMN "recipients_fixed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "contacts" ADD COLUMN "source" text;--> statement-breakpoint
ALTER TABLE "agent_actions" ADD CONSTRAINT "agent_actions_key_id_agent_keys_id_fk" FOREIGN KEY ("key_id") REFERENCES "public"."agent_keys"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "agent_actions_created" ON "agent_actions" USING btree ("created_at");--> statement-breakpoint
ALTER TABLE "campaigns" ADD CONSTRAINT "campaigns_requested_by_key_id_agent_keys_id_fk" FOREIGN KEY ("requested_by_key_id") REFERENCES "public"."agent_keys"("id") ON DELETE set null ON UPDATE no action;