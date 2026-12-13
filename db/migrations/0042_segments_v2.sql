CREATE TABLE "group_moves" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"contact_id" uuid NOT NULL,
	"from_group" text,
	"to_group" text,
	"at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "segment_sizes" (
	"filter_id" uuid NOT NULL,
	"day" date NOT NULL,
	"people" integer NOT NULL,
	CONSTRAINT "segment_sizes_filter_id_day_pk" PRIMARY KEY("filter_id","day")
);
--> statement-breakpoint
ALTER TABLE "contacts" ADD COLUMN "engagement" integer;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "country" text;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "city" text;--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "categories" jsonb;--> statement-breakpoint
ALTER TABLE "saved_filters" ADD COLUMN "counted_since" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "group_moves" ADD CONSTRAINT "group_moves_contact_id_contacts_id_fk" FOREIGN KEY ("contact_id") REFERENCES "public"."contacts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "segment_sizes" ADD CONSTRAINT "segment_sizes_filter_id_saved_filters_id_fk" FOREIGN KEY ("filter_id") REFERENCES "public"."saved_filters"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "group_moves_contact" ON "group_moves" USING btree ("contact_id","at");--> statement-breakpoint
CREATE INDEX "group_moves_at" ON "group_moves" USING btree ("at");--> statement-breakpoint
-- Orders and products copied before this have no address and no categories: the shop is read again from the start, once.
UPDATE "shops" SET "products_cursor" = null, "orders_cursor" = null, "products_page" = 1, "orders_page" = 1;
