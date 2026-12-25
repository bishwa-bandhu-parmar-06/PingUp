-- A relayed message the server checked against "only admins can send" and slow mode when it was sent.
ALTER TABLE "pending_messages" ADD COLUMN IF NOT EXISTS "checked" boolean DEFAULT false NOT NULL;
