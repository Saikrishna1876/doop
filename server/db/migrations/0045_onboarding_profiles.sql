CREATE TABLE "onboarding_profiles" (
	"user_id" text PRIMARY KEY NOT NULL,
	"role" text,
	"intent" text,
	"completed_at" bigint NOT NULL
);
