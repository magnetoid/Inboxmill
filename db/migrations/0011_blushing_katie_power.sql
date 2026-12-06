CREATE TABLE "predictions" (
	"contact_id" uuid PRIMARY KEY NOT NULL,
	"orders" integer NOT NULL,
	"avg_order_cents" bigint NOT NULL,
	"gap_days" double precision NOT NULL,
	"last_order_at" timestamp with time zone NOT NULL,
	"next_order_at" timestamp with time zone NOT NULL,
	"risk" text NOT NULL,
	"expected_cents" bigint NOT NULL,
	"computed_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "predictions" ADD CONSTRAINT "predictions_contact_id_contacts_id_fk" FOREIGN KEY ("contact_id") REFERENCES "public"."contacts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "predictions_risk" ON "predictions" USING btree ("risk");--> statement-breakpoint
CREATE INDEX "predictions_next" ON "predictions" USING btree ("next_order_at");