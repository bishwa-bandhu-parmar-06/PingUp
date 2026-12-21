-- Auth hardening: email verification after signup, Google linking that needs proof, set / change
-- password from Settings, and single-device sessions that say why they ended.
ALTER TYPE "public"."otp_purpose" ADD VALUE IF NOT EXISTS 'verify_email';--> statement-breakpoint
ALTER TYPE "public"."otp_purpose" ADD VALUE IF NOT EXISTS 'password';--> statement-breakpoint
-- why a device session ended (e.g. 'signed_in_elsewhere'), so a phone that was offline when it was
-- signed out learns the reason at its next refresh instead of a generic "please log in again"
ALTER TABLE "sessions" ADD COLUMN IF NOT EXISTS "revoke_reason" varchar(32);
