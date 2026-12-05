ALTER TABLE "oauth_client" ADD COLUMN "approved_userinfo_claims" text[] DEFAULT '{}' NOT NULL;
--> statement-breakpoint
UPDATE "oauth_client"
SET "scopes" = coalesce("scopes", ARRAY['openid', 'email', 'profile']),
    "approved_userinfo_claims" = ARRAY['name', 'given_name', 'family_name', 'picture', 'email', 'email_verified']
WHERE "skip_consent" IS TRUE;
--> statement-breakpoint
CREATE TABLE "userinfo_access_audit" (
  "id" text PRIMARY KEY NOT NULL,
  "client_id" text NOT NULL,
  "subject" text NOT NULL,
  "scopes" text[] NOT NULL,
  "created_at" timestamp with time zone NOT NULL,
  "expires_at" timestamp with time zone NOT NULL,
  "held" boolean DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE INDEX "userinfo_access_audit_expiry_idx" ON "userinfo_access_audit" USING btree ("expires_at") WHERE NOT "held";
--> statement-breakpoint
