ALTER TABLE "users" ADD COLUMN "email_verified_at" timestamp with time zone;--> statement-breakpoint
-- Backfill: Google only links verified addresses, so Google-linked accounts are proven. (Earlier OTP
-- rows can't be used: consumed_at is also set when a newer code replaces an unused one.)
UPDATE "users" SET "email_verified_at" = COALESCE("updated_at", now()) WHERE "google_id" IS NOT NULL;
