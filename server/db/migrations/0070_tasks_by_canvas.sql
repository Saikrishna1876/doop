DROP INDEX "feedback_canvas_idx";--> statement-breakpoint
DROP INDEX "tasks_canvas_idx";--> statement-breakpoint
CREATE INDEX "tasks_open_idx" ON "tasks" USING btree ("canvas_id") WHERE "tasks"."ended_at" is null;--> statement-breakpoint
CREATE INDEX "feedback_canvas_idx" ON "feedback" USING btree ("canvas_id","at");--> statement-breakpoint
CREATE INDEX "tasks_canvas_idx" ON "tasks" USING btree ("canvas_id","started_at");