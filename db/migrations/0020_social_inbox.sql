CREATE TABLE "social_boosts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"target_id" uuid NOT NULL,
	"ad_account_id" text NOT NULL,
	"ad_account_name" text NOT NULL,
	"currency" text NOT NULL,
	"budget_cents" integer NOT NULL,
	"days" integer NOT NULL,
	"goal" text NOT NULL,
	"link_url" text NOT NULL,
	"countries" jsonb NOT NULL,
	"age_min" integer NOT NULL,
	"age_max" integer NOT NULL,
	"payer" text NOT NULL,
	"status" text DEFAULT 'checked' NOT NULL,
	"idempotency_key" uuid DEFAULT gen_random_uuid() NOT NULL,
	"job_id" text,
	"ad_id" text,
	"spent_cents" integer,
	"results" jsonb,
	"created_by_key_id" uuid,
	"error" text,
	"started_at" timestamp with time zone,
	"ends_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "social_followers" (
	"account_id" uuid NOT NULL,
	"day" date NOT NULL,
	"followers" integer NOT NULL,
	CONSTRAINT "social_followers_account_id_day_pk" PRIMARY KEY("account_id","day")
);
--> statement-breakpoint
CREATE TABLE "social_inbox" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"kind" text NOT NULL,
	"external_id" text NOT NULL,
	"account_id" uuid NOT NULL,
	"author" text DEFAULT '' NOT NULL,
	"text" text DEFAULT '' NOT NULL,
	"about" text DEFAULT '' NOT NULL,
	"url" text,
	"rating" integer,
	"status" text DEFAULT 'open' NOT NULL,
	"received_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "social_metrics" (
	"target_id" uuid PRIMARY KEY NOT NULL,
	"values" jsonb NOT NULL,
	"read_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "social_replies" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"item_id" uuid NOT NULL,
	"text" text NOT NULL,
	"status" text NOT NULL,
	"idempotency_key" uuid DEFAULT gen_random_uuid() NOT NULL,
	"created_by_key_id" uuid,
	"error" text,
	"sent_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "social_boosts" ADD CONSTRAINT "social_boosts_target_id_social_post_targets_id_fk" FOREIGN KEY ("target_id") REFERENCES "public"."social_post_targets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "social_followers" ADD CONSTRAINT "social_followers_account_id_social_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."social_accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "social_inbox" ADD CONSTRAINT "social_inbox_account_id_social_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."social_accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "social_metrics" ADD CONSTRAINT "social_metrics_target_id_social_post_targets_id_fk" FOREIGN KEY ("target_id") REFERENCES "public"."social_post_targets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "social_replies" ADD CONSTRAINT "social_replies_item_id_social_inbox_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."social_inbox"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "social_boosts_status" ON "social_boosts" USING btree ("status");--> statement-breakpoint
CREATE INDEX "social_boosts_target" ON "social_boosts" USING btree ("target_id");--> statement-breakpoint
CREATE UNIQUE INDEX "social_inbox_once" ON "social_inbox" USING btree ("kind","external_id");--> statement-breakpoint
CREATE INDEX "social_inbox_status" ON "social_inbox" USING btree ("status","received_at");--> statement-breakpoint
CREATE INDEX "social_replies_item" ON "social_replies" USING btree ("item_id");