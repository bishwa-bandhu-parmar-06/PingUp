-- ✓✓ from the push: when the recipient's phone got it, before the app could decrypt it.
ALTER TABLE "pending_messages" ADD COLUMN IF NOT EXISTS "delivered_at" timestamp with time zone;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "pending_messages_sender_delivered_idx" ON "pending_messages" USING btree ("sender_id") WHERE "pending_messages"."delivered_at" is not null;
