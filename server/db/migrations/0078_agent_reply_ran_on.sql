ALTER TABLE "feedback" ADD COLUMN IF NOT EXISTS "ran_on" text;--> statement-breakpoint
ALTER TABLE "tasks" ADD COLUMN IF NOT EXISTS "ran_on" text;