CREATE TABLE "component_refs" (
	"frame_id" text NOT NULL,
	"component_id" text NOT NULL,
	"placed" integer NOT NULL,
	CONSTRAINT "component_refs_frame_id_component_id_pk" PRIMARY KEY("frame_id","component_id")
);
--> statement-breakpoint
ALTER TABLE "frames" ADD COLUMN "outline_at" bigint;--> statement-breakpoint
ALTER TABLE "frames" ADD COLUMN "html_length" integer;--> statement-breakpoint
ALTER TABLE "frames" ADD COLUMN "colors" jsonb;--> statement-breakpoint
ALTER TABLE "frames" ADD COLUMN "fonts" jsonb;--> statement-breakpoint
ALTER TABLE "frames" ADD COLUMN "sync_marker" text;--> statement-breakpoint
ALTER TABLE "component_refs" ADD CONSTRAINT "component_refs_frame_id_frames_id_fk" FOREIGN KEY ("frame_id") REFERENCES "public"."frames"("id") ON DELETE cascade ON UPDATE no action;