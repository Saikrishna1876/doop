CREATE INDEX "canvases_owner_idx" ON "canvases" USING btree ("owner_id");--> statement-breakpoint
CREATE INDEX "canvases_workspace_idx" ON "canvases" USING btree ("workspace_id");--> statement-breakpoint
CREATE INDEX "canvases_link_access_idx" ON "canvases" USING btree ("link_access");