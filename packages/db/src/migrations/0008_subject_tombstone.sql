CREATE TABLE "subject_tombstone" (
	"subject" text PRIMARY KEY NOT NULL,
	"deleted_at" timestamp with time zone NOT NULL,
	"expires_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE INDEX "subject_tombstone_expiry_idx" ON "subject_tombstone" USING btree ("expires_at");