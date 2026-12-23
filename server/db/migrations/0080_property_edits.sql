CREATE TABLE "property_edits" (
	"canvas_id" text NOT NULL,
	"request_id" text NOT NULL,
	"digest" text NOT NULL,
	"version" bigint NOT NULL,
	"changed" boolean NOT NULL,
	"expires_at" bigint NOT NULL,
	CONSTRAINT "property_edits_canvas_id_request_id_pk" PRIMARY KEY("canvas_id","request_id")
);
--> statement-breakpoint
CREATE INDEX "property_edits_expiry_idx" ON "property_edits" USING btree ("canvas_id","expires_at");