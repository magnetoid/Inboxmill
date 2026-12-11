CREATE TABLE "form_prizes" (
	"form_id" uuid NOT NULL,
	"contact_id" uuid NOT NULL,
	"label" text NOT NULL,
	"code" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "form_prizes_form_id_contact_id_pk" PRIMARY KEY("form_id","contact_id")
);
--> statement-breakpoint
ALTER TABLE "forms" ADD COLUMN "content_b" jsonb;--> statement-breakpoint
ALTER TABLE "forms" ADD COLUMN "test_started_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "predictions" ADD COLUMN "customer_group" text;--> statement-breakpoint
ALTER TABLE "site_events" ADD COLUMN "variant" text;--> statement-breakpoint
ALTER TABLE "form_prizes" ADD CONSTRAINT "form_prizes_form_id_forms_id_fk" FOREIGN KEY ("form_id") REFERENCES "public"."forms"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "form_prizes" ADD CONSTRAINT "form_prizes_contact_id_contacts_id_fk" FOREIGN KEY ("contact_id") REFERENCES "public"."contacts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "predictions_group" ON "predictions" USING btree ("customer_group");