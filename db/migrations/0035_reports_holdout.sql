CREATE TABLE "campaign_holdouts" (
	"campaign_id" uuid NOT NULL,
	"contact_id" uuid NOT NULL,
	CONSTRAINT "campaign_holdouts_campaign_id_contact_id_pk" PRIMARY KEY("campaign_id","contact_id")
);
--> statement-breakpoint
ALTER TABLE "campaigns" ADD COLUMN "holdout_percent" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "flow_runs" ADD COLUMN "held_out" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "flows" ADD COLUMN "holdout_percent" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "flows" ADD COLUMN "holdout_since" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "campaign_holdouts" ADD CONSTRAINT "campaign_holdouts_campaign_id_campaigns_id_fk" FOREIGN KEY ("campaign_id") REFERENCES "public"."campaigns"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "campaign_holdouts" ADD CONSTRAINT "campaign_holdouts_contact_id_contacts_id_fk" FOREIGN KEY ("contact_id") REFERENCES "public"."contacts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "campaign_holdouts_contact" ON "campaign_holdouts" USING btree ("contact_id");