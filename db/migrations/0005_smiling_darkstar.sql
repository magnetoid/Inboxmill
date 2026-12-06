CREATE TABLE "sites" (
	"host" text PRIMARY KEY NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "contacts" ADD COLUMN "confirm_wanted_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "contacts" ADD COLUMN "confirm_nonce" text;--> statement-breakpoint
ALTER TABLE "contacts" ADD COLUMN "confirm_sends" integer DEFAULT 0 NOT NULL;