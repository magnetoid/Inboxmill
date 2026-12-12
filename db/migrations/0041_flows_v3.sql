CREATE TABLE "flow_passes" (
	"run_id" uuid NOT NULL,
	"step_id" text NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	"outcome" text,
	CONSTRAINT "flow_passes_run_id_step_id_pk" PRIMARY KEY("run_id","step_id")
);
--> statement-breakpoint
ALTER TABLE "flow_runs" ADD COLUMN "waiting_at" text;--> statement-breakpoint
ALTER TABLE "flow_runs" ADD COLUMN "waiting_for" text;--> statement-breakpoint
ALTER TABLE "flow_runs" ADD COLUMN "waiting_since" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "flows" ADD COLUMN "rules" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "flows" ADD COLUMN "tests" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "flow_passes" ADD CONSTRAINT "flow_passes_run_id_flow_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."flow_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "flow_passes_step" ON "flow_passes" USING btree ("step_id","at");