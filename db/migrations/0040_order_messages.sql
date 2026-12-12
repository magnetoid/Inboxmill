CREATE TABLE "product_gaps" (
	"product" text PRIMARY KEY NOT NULL,
	"days" double precision NOT NULL,
	"people" integer NOT NULL
);
--> statement-breakpoint
DROP INDEX "flow_runs_one_waiting";--> statement-breakpoint
ALTER TABLE "contacts" ADD COLUMN "customer_only" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "flows" ADD COLUMN "transactional" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "stage" text;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "refunded_cents" bigint;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "tracking" jsonb;--> statement-breakpoint
CREATE UNIQUE INDEX "flow_runs_one_waiting" ON "flow_runs" USING btree ("flow_id","contact_id") WHERE status = 'waiting' and entry_key not like 'order:%';