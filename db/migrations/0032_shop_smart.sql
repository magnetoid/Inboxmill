ALTER TYPE "public"."form_kind" ADD VALUE 'stock';--> statement-breakpoint
ALTER TYPE "public"."site_event_kind" ADD VALUE 'remove_from_cart';--> statement-breakpoint
CREATE TABLE "product_pairs" (
	"product" text NOT NULL,
	"other" text NOT NULL,
	"people" integer NOT NULL,
	CONSTRAINT "product_pairs_product_other_pk" PRIMARY KEY("product","other")
);
--> statement-breakpoint
CREATE TABLE "stock_alerts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"contact_id" uuid NOT NULL,
	"product_id" uuid NOT NULL,
	"notified_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "in_stock" boolean;--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "restocked_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "price_before_cents" bigint;--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "price_dropped_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "created_at" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "stock_alerts" ADD CONSTRAINT "stock_alerts_contact_id_contacts_id_fk" FOREIGN KEY ("contact_id") REFERENCES "public"."contacts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_alerts" ADD CONSTRAINT "stock_alerts_product_id_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."products"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "stock_alerts_open" ON "stock_alerts" USING btree ("contact_id","product_id") WHERE "stock_alerts"."notified_at" is null;--> statement-breakpoint
CREATE INDEX "stock_alerts_product" ON "stock_alerts" USING btree ("product_id");--> statement-breakpoint
CREATE INDEX "products_sku" ON "products" USING btree ("sku");--> statement-breakpoint
CREATE INDEX "products_page" ON "products" USING btree (rtrim(split_part(split_part("url", '#', 1), '?', 1), '/'));--> statement-breakpoint
-- Products copied before this know nothing about stock: copy them once more.
UPDATE "shops" SET "products_cursor" = NULL, "products_page" = 1;
