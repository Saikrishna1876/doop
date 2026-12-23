DROP INDEX "activity_canvas_idx";--> statement-breakpoint
CREATE INDEX "activity_canvas_at_idx" ON "activity" USING btree ("canvas_id","at");