CREATE INDEX "events_kind_created" ON "events" USING btree ("kind","created_at");--> statement-breakpoint
CREATE INDEX "flow_runs_contact" ON "flow_runs" USING btree ("contact_id");--> statement-breakpoint
CREATE INDEX "messages_created" ON "messages" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "sends_sent_at" ON "sends" USING btree ("sent_at");--> statement-breakpoint
CREATE INDEX "sends_first_opened_at" ON "sends" USING btree ("first_opened_at");--> statement-breakpoint
CREATE INDEX "sends_first_clicked_at" ON "sends" USING btree ("first_clicked_at");