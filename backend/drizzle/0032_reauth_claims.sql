-- Re-authentication codes, separate owner PIN lockout, and the claim time of scheduled messages.
ALTER TYPE "public"."otp_purpose" ADD VALUE IF NOT EXISTS 'reauth';--> statement-breakpoint
ALTER TABLE "two_step_pins" ADD COLUMN IF NOT EXISTS "owner_failures" smallint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "two_step_pins" ADD COLUMN IF NOT EXISTS "owner_lockouts" smallint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "two_step_pins" ADD COLUMN IF NOT EXISTS "owner_locked_until" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "scheduled_messages" ADD COLUMN IF NOT EXISTS "claimed_at" timestamp with time zone;
