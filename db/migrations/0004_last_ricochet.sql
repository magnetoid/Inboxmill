CREATE TYPE "public"."form_kind" AS ENUM('popup', 'slide_in', 'bar', 'embedded');--> statement-breakpoint
CREATE TYPE "public"."form_status" AS ENUM('draft', 'live', 'paused');--> statement-breakpoint
CREATE TYPE "public"."site_event_kind" AS ENUM('page_view', 'product_view', 'form_view', 'form_submit');--> statement-breakpoint
ALTER TYPE "public"."contact_status" ADD VALUE 'pending';--> statement-breakpoint
CREATE TABLE "forms" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"kind" "form_kind" NOT NULL,
	"status" "form_status" DEFAULT 'draft' NOT NULL,
	"content" jsonb NOT NULL,
	"trigger" jsonb NOT NULL,
	"tags" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"confirm" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "site_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"visitor_id" uuid NOT NULL,
	"contact_id" uuid,
	"kind" "site_event_kind" NOT NULL,
	"url" text NOT NULL,
	"title" text,
	"product" jsonb,
	"form_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "visitors" (
	"id" uuid PRIMARY KEY NOT NULL,
	"contact_id" uuid,
	"first_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "contacts" ADD COLUMN "confirm_sent_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "site_events" ADD CONSTRAINT "site_events_visitor_id_visitors_id_fk" FOREIGN KEY ("visitor_id") REFERENCES "public"."visitors"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "site_events" ADD CONSTRAINT "site_events_contact_id_contacts_id_fk" FOREIGN KEY ("contact_id") REFERENCES "public"."contacts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "site_events" ADD CONSTRAINT "site_events_form_id_forms_id_fk" FOREIGN KEY ("form_id") REFERENCES "public"."forms"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "visitors" ADD CONSTRAINT "visitors_contact_id_contacts_id_fk" FOREIGN KEY ("contact_id") REFERENCES "public"."contacts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "site_events_contact" ON "site_events" USING btree ("contact_id","created_at");--> statement-breakpoint
CREATE INDEX "site_events_visitor" ON "site_events" USING btree ("visitor_id");--> statement-breakpoint
CREATE INDEX "site_events_form" ON "site_events" USING btree ("form_id","kind");--> statement-breakpoint
CREATE INDEX "site_events_created" ON "site_events" USING btree ("created_at");