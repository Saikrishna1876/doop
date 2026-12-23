CREATE TABLE "jwks" (
	"id" text PRIMARY KEY NOT NULL,
	"public_key" text NOT NULL,
	"private_key" text NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"expires_at" timestamp,
	"alg" text,
	"crv" text
);
--> statement-breakpoint
CREATE TABLE "oauth_opaque_access_token" (
	"id" text PRIMARY KEY NOT NULL,
	"token" text NOT NULL,
	"client_id" text NOT NULL,
	"session_id" text,
	"user_id" text,
	"reference_id" text,
	"authorization_code_id" text,
	"resources" text[],
	"requested_user_info_claims" text[],
	"refresh_id" text,
	"expires_at" timestamp NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"revoked" timestamp,
	"confirmation" jsonb,
	"scopes" text[] NOT NULL,
	"last_used_at" timestamp,
	CONSTRAINT "oauth_opaque_access_token_token_unique" UNIQUE("token")
);
--> statement-breakpoint
CREATE TABLE "oauth_client" (
	"id" text PRIMARY KEY NOT NULL,
	"client_id" text NOT NULL,
	"client_secret" text,
	"client_discovery_id" text,
	"disabled" boolean DEFAULT false,
	"skip_consent" boolean,
	"enable_end_session" boolean,
	"subject_type" text,
	"scopes" text[],
	"client_credentials_scopes" text[],
	"user_id" text,
	"created_at" timestamp DEFAULT now(),
	"updated_at" timestamp DEFAULT now(),
	"name" text,
	"uri" text,
	"icon" text,
	"contacts" text[],
	"tos" text,
	"policy" text,
	"software_id" text,
	"software_version" text,
	"software_statement" text,
	"redirect_uris" text[] NOT NULL,
	"post_logout_redirect_uris" text[],
	"backchannel_logout_uri" text,
	"backchannel_logout_session_required" boolean,
	"token_endpoint_auth_method" text,
	"application_type" text,
	"jwks" text,
	"jwks_uri" text,
	"grant_types" text[],
	"response_types" text[],
	"require_pkce" boolean,
	"dpop_bound_access_tokens" boolean DEFAULT false,
	"reference_id" text,
	"metadata" jsonb,
	CONSTRAINT "oauth_client_client_id_unique" UNIQUE("client_id")
);
--> statement-breakpoint
CREATE TABLE "oauth_client_assertion" (
	"id" text PRIMARY KEY NOT NULL,
	"expires_at" timestamp NOT NULL
);
--> statement-breakpoint
CREATE TABLE "oauth_client_resource" (
	"id" text PRIMARY KEY NOT NULL,
	"client_id" text NOT NULL,
	"resource_id" text NOT NULL,
	"metadata" jsonb,
	"created_at" timestamp DEFAULT now()
);
--> statement-breakpoint
CREATE TABLE "oauth_client_consent" (
	"id" text PRIMARY KEY NOT NULL,
	"client_id" text NOT NULL,
	"user_id" text,
	"reference_id" text,
	"resources" text[],
	"requested_user_info_claims" text[],
	"scopes" text[] NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "oauth_refresh_token" (
	"id" text PRIMARY KEY NOT NULL,
	"token" text NOT NULL,
	"client_id" text NOT NULL,
	"session_id" text,
	"user_id" text NOT NULL,
	"reference_id" text,
	"authorization_code_id" text,
	"resources" text[],
	"requested_user_info_claims" text[],
	"expires_at" timestamp NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"revoked" timestamp,
	"rotated_at" timestamp,
	"rotation_replay_response" text,
	"rotation_replay_expires_at" timestamp,
	"auth_time" timestamp,
	"confirmation" jsonb,
	"scopes" text[] NOT NULL,
	CONSTRAINT "oauth_refresh_token_token_unique" UNIQUE("token")
);
--> statement-breakpoint
CREATE TABLE "oauth_resource" (
	"id" text PRIMARY KEY NOT NULL,
	"identifier" text NOT NULL,
	"name" text NOT NULL,
	"access_token_ttl" integer,
	"refresh_token_ttl" integer,
	"signing_algorithm" text,
	"signing_key_id" text,
	"allowed_scopes" text[],
	"custom_claims" jsonb,
	"dpop_bound_access_tokens_required" boolean DEFAULT false,
	"disabled" boolean DEFAULT false,
	"created_at" timestamp DEFAULT now(),
	"updated_at" timestamp DEFAULT now(),
	"policy_version" integer DEFAULT 1,
	"metadata" jsonb,
	CONSTRAINT "oauth_resource_identifier_unique" UNIQUE("identifier")
);
--> statement-breakpoint
ALTER TABLE "oauth_opaque_access_token" ADD CONSTRAINT "oauth_opaque_access_token_client_id_oauth_client_client_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."oauth_client"("client_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "oauth_opaque_access_token" ADD CONSTRAINT "oauth_opaque_access_token_session_id_session_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."session"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "oauth_opaque_access_token" ADD CONSTRAINT "oauth_opaque_access_token_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "oauth_opaque_access_token" ADD CONSTRAINT "oauth_opaque_access_token_refresh_id_oauth_refresh_token_id_fk" FOREIGN KEY ("refresh_id") REFERENCES "public"."oauth_refresh_token"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "oauth_client" ADD CONSTRAINT "oauth_client_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "oauth_client_resource" ADD CONSTRAINT "oauth_client_resource_client_id_oauth_client_client_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."oauth_client"("client_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "oauth_client_resource" ADD CONSTRAINT "oauth_client_resource_resource_id_oauth_resource_identifier_fk" FOREIGN KEY ("resource_id") REFERENCES "public"."oauth_resource"("identifier") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "oauth_client_consent" ADD CONSTRAINT "oauth_client_consent_client_id_oauth_client_client_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."oauth_client"("client_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "oauth_client_consent" ADD CONSTRAINT "oauth_client_consent_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "oauth_refresh_token" ADD CONSTRAINT "oauth_refresh_token_client_id_oauth_client_client_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."oauth_client"("client_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "oauth_refresh_token" ADD CONSTRAINT "oauth_refresh_token_session_id_session_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."session"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "oauth_refresh_token" ADD CONSTRAINT "oauth_refresh_token_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "oauth_opaque_access_token_client_idx" ON "oauth_opaque_access_token" USING btree ("client_id");--> statement-breakpoint
CREATE INDEX "oauth_opaque_access_token_session_idx" ON "oauth_opaque_access_token" USING btree ("session_id");--> statement-breakpoint
CREATE INDEX "oauth_opaque_access_token_user_idx" ON "oauth_opaque_access_token" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "oauth_opaque_access_token_code_idx" ON "oauth_opaque_access_token" USING btree ("authorization_code_id");--> statement-breakpoint
CREATE INDEX "oauth_opaque_access_token_refresh_idx" ON "oauth_opaque_access_token" USING btree ("refresh_id");--> statement-breakpoint
CREATE INDEX "oauth_client_user_idx" ON "oauth_client" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "oauth_client_resource_client_idx" ON "oauth_client_resource" USING btree ("client_id");--> statement-breakpoint
CREATE INDEX "oauth_client_resource_resource_idx" ON "oauth_client_resource" USING btree ("resource_id");--> statement-breakpoint
CREATE INDEX "oauth_client_consent_client_idx" ON "oauth_client_consent" USING btree ("client_id");--> statement-breakpoint
CREATE INDEX "oauth_client_consent_user_idx" ON "oauth_client_consent" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "oauth_refresh_token_client_idx" ON "oauth_refresh_token" USING btree ("client_id");--> statement-breakpoint
CREATE INDEX "oauth_refresh_token_session_idx" ON "oauth_refresh_token" USING btree ("session_id");--> statement-breakpoint
CREATE INDEX "oauth_refresh_token_user_idx" ON "oauth_refresh_token" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "oauth_refresh_token_code_idx" ON "oauth_refresh_token" USING btree ("authorization_code_id");--> statement-breakpoint
-- Everything below is written by hand: it copies what better-auth 1.6's MCP plugin stored
-- (oauth_application, oauth_access_token, oauth_consent, left as they are) into the tables
-- of @better-auth/oauth-provider, so the clients people connected keep working on the tokens
-- they hold. The provider stores a token or a client secret as the unpadded base64url of its
-- SHA-256 and looks one up by hashing what it is handed, so a hash made here is found by the
-- value the client already has. tests/oauthProviderMigration.server.test.ts runs it.
INSERT INTO "oauth_client" ("id", "client_id", "client_secret", "disabled", "user_id", "created_at", "updated_at", "name", "icon", "redirect_uris", "token_endpoint_auth_method", "application_type", "grant_types", "response_types", "require_pkce")
SELECT a."id", a."client_id",
	CASE WHEN a."type" = 'public' OR coalesce(a."client_secret", '') = '' THEN NULL ELSE translate(rtrim(encode(sha256(convert_to(a."client_secret", 'UTF8')), 'base64'), '='), '+/', '-_') END,
	coalesce(a."disabled", false),
	(SELECT u."id" FROM "user" u WHERE u."id" = a."user_id"),
	a."created_at", a."updated_at", a."name", a."icon",
	array_remove(string_to_array(a."redirect_urls", ','), ''),
	-- a client that was given no secret is a public one; the old endpoint took a secret in the
	-- header or the body alike, which server/mcpOAuth.ts still allows whichever is named here
	CASE WHEN a."type" = 'public' OR coalesce(a."client_secret", '') = '' THEN 'none' ELSE 'client_secret_post' END,
	-- only a client whose every redirect is https is a web client: any other may use its
	-- loopback and private-scheme redirects, as it could
	CASE WHEN EXISTS (SELECT 1 FROM unnest(string_to_array(a."redirect_urls", ',')) r WHERE r <> '' AND r NOT ILIKE 'https://%') THEN 'native' ELSE 'web' END,
	ARRAY['authorization_code', 'refresh_token'],
	ARRAY['code'],
	-- the old endpoint asked PKCE of public clients only
	CASE WHEN a."type" = 'public' OR coalesce(a."client_secret", '') = '' THEN NULL ELSE false END
FROM "oauth_application" a
ON CONFLICT DO NOTHING;--> statement-breakpoint
-- One old row held an access token and its refresh token. The old endpoint refreshed only a
-- token granted offline_access, so only those become refresh tokens.
INSERT INTO "oauth_refresh_token" ("id", "token", "client_id", "user_id", "expires_at", "created_at", "scopes")
SELECT t."id", translate(rtrim(encode(sha256(convert_to(t."refresh_token", 'UTF8')), 'base64'), '='), '+/', '-_'), t."client_id", t."user_id", t."refresh_token_expires_at", t."created_at", array_remove(regexp_split_to_array(btrim(t."scopes"), '\s+'), '')
FROM "oauth_access_token" t
JOIN "oauth_client" c ON c."client_id" = t."client_id"
JOIN "user" u ON u."id" = t."user_id"
WHERE t."refresh_token" IS NOT NULL AND t."refresh_token_expires_at" IS NOT NULL
	AND 'offline_access' = ANY (array_remove(regexp_split_to_array(btrim(t."scopes"), '\s+'), ''))
ON CONFLICT DO NOTHING;--> statement-breakpoint
INSERT INTO "oauth_opaque_access_token" ("id", "token", "client_id", "user_id", "refresh_id", "expires_at", "created_at", "scopes", "last_used_at")
SELECT t."id", translate(rtrim(encode(sha256(convert_to(t."access_token", 'UTF8')), 'base64'), '='), '+/', '-_'), t."client_id", t."user_id",
	(SELECT r."id" FROM "oauth_refresh_token" r WHERE r."id" = t."id"),
	coalesce(t."access_token_expires_at", t."created_at"), t."created_at", array_remove(regexp_split_to_array(btrim(t."scopes"), '\s+'), ''), t."updated_at"
FROM "oauth_access_token" t
JOIN "oauth_client" c ON c."client_id" = t."client_id"
JOIN "user" u ON u."id" = t."user_id"
ON CONFLICT DO NOTHING;--> statement-breakpoint
-- The provider reads one approval per person and client, so several old rows become one
-- holding every scope any of them approved.
INSERT INTO "oauth_client_consent" ("id", "client_id", "user_id", "scopes", "created_at", "updated_at")
SELECT min(g."id"), g."client_id", g."user_id", array_agg(DISTINCT s.scope), min(g."created_at"), max(g."updated_at")
FROM "oauth_consent" g
JOIN "oauth_client" c ON c."client_id" = g."client_id"
JOIN "user" u ON u."id" = g."user_id"
CROSS JOIN LATERAL unnest(array_remove(regexp_split_to_array(btrim(g."scopes"), '\s+'), '')) AS s(scope)
WHERE g."consent_given"
GROUP BY g."client_id", g."user_id"
ON CONFLICT DO NOTHING;
