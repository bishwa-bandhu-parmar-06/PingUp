-- Group slow mode: the admin's interval, and each member's last message time for the relay check.
ALTER TABLE "chats" ADD COLUMN IF NOT EXISTS "slow_mode_seconds" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "chat_members" ADD COLUMN IF NOT EXISTS "slow_sent_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "chat_members" ADD COLUMN IF NOT EXISTS "slow_message_id" varchar(80);
