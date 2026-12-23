-- Expire pre-registry visitor tickets once. A reconnect records visitors who still have
-- access. Installations that already track visitors must keep their current tickets.
UPDATE "canvases" SET "pending_actor_revoke" = 'actor-visitors-v1'
WHERE to_regclass('public.actor_ticket_holders') IS NULL
  AND "frame_store" = 'actor' AND "pending_actor_revoke" IS NULL
  AND ("owner_id" IS NULL OR "link_access" IN ('view','comment','edit'));
--> statement-breakpoint
-- Either table may already exist. Keep its rows, including pinned frames and outstanding access grants.
CREATE TABLE IF NOT EXISTS "actor_ticket_holders" (
	"user_id" text NOT NULL,
	"canvas_id" text NOT NULL,
	CONSTRAINT "actor_ticket_holders_user_id_canvas_id_pk" PRIMARY KEY("user_id","canvas_id"),
	CONSTRAINT "actor_ticket_holders_canvas_id_canvases_id_fk" FOREIGN KEY ("canvas_id") REFERENCES "public"."canvases"("id") ON DELETE cascade ON UPDATE no action
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "memory_references" (
	"id" text PRIMARY KEY NOT NULL,
	"canvas_id" text NOT NULL,
	"frame_id" text NOT NULL,
	"title" text NOT NULL,
	"html" text NOT NULL,
	"width" double precision NOT NULL,
	"height" double precision NOT NULL,
	"pinned_by" text NOT NULL,
	"pinned_at" bigint NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "actor_ticket_canvas_idx" ON "actor_ticket_holders" USING btree ("canvas_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "memory_references_canvas_idx" ON "memory_references" USING btree ("canvas_id");