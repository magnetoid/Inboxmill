CREATE TABLE "text_stops" (
	"phone_hash" text NOT NULL,
	"channel" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "text_stops_phone_hash_channel_pk" PRIMARY KEY("phone_hash","channel")
);
--> statement-breakpoint
ALTER TABLE "flow_runs" ADD COLUMN "tries" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "imports" ADD COLUMN "started_by" text;--> statement-breakpoint
ALTER TABLE "imports" ADD COLUMN "consent_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "visitors" ADD COLUMN "known_by" text;--> statement-breakpoint
CREATE INDEX "contacts_created" ON "contacts" USING btree ("created_at" DESC NULLS FIRST,"email");--> statement-breakpoint
CREATE INDEX "flow_runs_flow_status" ON "flow_runs" USING btree ("flow_id","status");