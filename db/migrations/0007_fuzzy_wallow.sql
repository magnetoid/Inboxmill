ALTER TABLE "orders" ALTER COLUMN "total_cents" SET DATA TYPE bigint;--> statement-breakpoint
ALTER TABLE "products" ALTER COLUMN "price_cents" SET DATA TYPE bigint;--> statement-breakpoint
ALTER TABLE "shops" ADD COLUMN "products_page" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "shops" ADD COLUMN "orders_page" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
CREATE INDEX "sends_contact" ON "sends" USING btree ("contact_id");