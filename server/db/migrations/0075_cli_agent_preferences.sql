CREATE TABLE "cli_agent_preferences" (
	"user_id" text NOT NULL,
	"agent" text NOT NULL,
	"enabled" boolean DEFAULT false NOT NULL,
	"model" text DEFAULT 'default' NOT NULL,
	"models" jsonb DEFAULT '[]'::jsonb NOT NULL,
	CONSTRAINT "cli_agent_preferences_user_id_agent_pk" PRIMARY KEY("user_id","agent")
);
