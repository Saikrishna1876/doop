CREATE TABLE "actor_content_outbox" (
	"canvas_id" text NOT NULL,
	"kind" text NOT NULL,
	"key" text NOT NULL,
	"value" jsonb,
	"updated_at" bigint NOT NULL,
	CONSTRAINT "actor_content_outbox_canvas_id_kind_key_pk" PRIMARY KEY("canvas_id","kind","key")
);
--> statement-breakpoint
ALTER TABLE "canvases" ADD COLUMN "content_store" text;