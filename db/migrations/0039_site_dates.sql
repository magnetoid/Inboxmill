CREATE TABLE "form_signups" (
	"form_id" uuid NOT NULL,
	"contact_id" uuid NOT NULL,
	"at" timestamp with time zone NOT NULL,
	CONSTRAINT "form_signups_form_id_contact_id_pk" PRIMARY KEY("form_id","contact_id")
);
--> statement-breakpoint
ALTER TABLE "contacts" ADD COLUMN "last_visit_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "form_signups" ADD CONSTRAINT "form_signups_form_id_forms_id_fk" FOREIGN KEY ("form_id") REFERENCES "public"."forms"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "form_signups" ADD CONSTRAINT "form_signups_contact_id_contacts_id_fk" FOREIGN KEY ("contact_id") REFERENCES "public"."contacts"("id") ON DELETE cascade ON UPDATE no action;