CREATE TABLE "profile_change_audit" (
  "id" text PRIMARY KEY NOT NULL,
  "actor" text NOT NULL,
  "subject" text NOT NULL,
  "event" text NOT NULL,
  "created_at" timestamp with time zone NOT NULL,
  "expires_at" timestamp with time zone NOT NULL,
  "held" boolean DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE INDEX "profile_change_audit_expiry_idx" ON "profile_change_audit" USING btree ("expires_at") WHERE NOT "held";
