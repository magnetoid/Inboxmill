CREATE TABLE "hub_codes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"email" text NOT NULL,
	"code" text,
	"sent_at" timestamp with time zone,
	"tries" integer DEFAULT 0 NOT NULL,
	"used_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "wishlist_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"product_id" uuid NOT NULL,
	"contact_id" uuid,
	"visitor_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "wishlist_owner" CHECK (num_nonnulls("wishlist_items"."contact_id", "wishlist_items"."visitor_id") = 1)
);
--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "stock" integer;--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "stock_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "wishlist_items" ADD CONSTRAINT "wishlist_items_product_id_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."products"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wishlist_items" ADD CONSTRAINT "wishlist_items_contact_id_contacts_id_fk" FOREIGN KEY ("contact_id") REFERENCES "public"."contacts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wishlist_items" ADD CONSTRAINT "wishlist_items_visitor_id_visitors_id_fk" FOREIGN KEY ("visitor_id") REFERENCES "public"."visitors"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "hub_codes_email" ON "hub_codes" USING btree ("email","created_at");--> statement-breakpoint
CREATE INDEX "hub_codes_open" ON "hub_codes" USING btree ("created_at") WHERE "hub_codes"."sent_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "wishlist_contact" ON "wishlist_items" USING btree ("contact_id","product_id");--> statement-breakpoint
CREATE UNIQUE INDEX "wishlist_visitor" ON "wishlist_items" USING btree ("visitor_id","product_id");--> statement-breakpoint
CREATE INDEX "wishlist_product" ON "wishlist_items" USING btree ("product_id");