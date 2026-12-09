CREATE TABLE "approvals" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"kind" text NOT NULL,
	"subject_id" uuid NOT NULL,
	"summary" text NOT NULL,
	"seen_hash" text NOT NULL,
	"requested_by_key_id" uuid NOT NULL,
	"note" text,
	"status" text DEFAULT 'pending' NOT NULL,
	"reason" text,
	"error" text,
	"decided_by" text,
	"decided_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "audit_log" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"actor_kind" text NOT NULL,
	"actor_id" text,
	"action" text NOT NULL,
	"target" text,
	"summary" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "connections" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"connector" text NOT NULL,
	"kind" text NOT NULL,
	"config" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"secret" text NOT NULL,
	"state" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"last_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "webhook_events" (
	"connector" text NOT NULL,
	"external_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "webhook_events_connector_external_id_pk" PRIMARY KEY("connector","external_id")
);
--> statement-breakpoint
ALTER TABLE "shops" ALTER COLUMN "consumer_key" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "shops" ALTER COLUMN "secret" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "shops" ADD COLUMN "connection_id" uuid;--> statement-breakpoint
CREATE UNIQUE INDEX "approvals_one_open" ON "approvals" USING btree ("kind","subject_id") WHERE "approvals"."status" in ('pending', 'applying');--> statement-breakpoint
CREATE INDEX "approvals_status" ON "approvals" USING btree ("status","created_at");--> statement-breakpoint
CREATE INDEX "approvals_key" ON "approvals" USING btree ("requested_by_key_id");--> statement-breakpoint
CREATE INDEX "audit_log_created" ON "audit_log" USING btree ("created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "connections_one_active" ON "connections" USING btree ("kind") WHERE "connections"."active" = true;--> statement-breakpoint
CREATE INDEX "webhook_events_created" ON "webhook_events" USING btree ("created_at");--> statement-breakpoint
ALTER TABLE "shops" ADD CONSTRAINT "shops_connection_id_connections_id_fk" FOREIGN KEY ("connection_id") REFERENCES "public"."connections"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
-- The keys and passwords already saved move into "connections". They stay encrypted as they are. The old rows are left alone, so the previous version still starts.
INSERT INTO "connections" ("connector", "kind", "config", "secret", "state", "created_at")
SELECT p."kind"::text, 'mail',
  p."config" || jsonb_build_object('fromName', p."from_name", 'fromEmail', p."from_email", 'ratePerSecond', p."rate_per_second"),
  p."secret",
  CASE WHEN p."last_notification_at" IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('lastNotificationAt', to_char(p."last_notification_at" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')) END,
  p."created_at"
FROM "providers" p WHERE p."active";--> statement-breakpoint
INSERT INTO "connections" ("connector", "kind", "config", "secret")
SELECT 'twilio', 'text', s."value" - 'token', s."value"->>'token' FROM "settings" s WHERE s."key" = 'twilio' AND s."value" ? 'token';--> statement-breakpoint
INSERT INTO "connections" ("connector", "kind", "config", "secret", "created_at")
SELECT s."kind", 'shop', jsonb_build_object('url', s."url", 'consumerKey', s."consumer_key"), s."secret", s."created_at" FROM "shops" s ORDER BY s."created_at" LIMIT 1;--> statement-breakpoint
UPDATE "shops" SET "connection_id" = (SELECT c."id" FROM "connections" c WHERE c."kind" = 'shop');
