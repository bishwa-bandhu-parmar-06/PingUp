-- Scheduled messages (ciphertext only, released by the server at send_at) and message requests.
CREATE TABLE IF NOT EXISTS "scheduled_messages" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"sender_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE cascade,
	"chat_id" uuid NOT NULL REFERENCES "chats"("id") ON DELETE cascade,
	"message_id" varchar(80) NOT NULL,
	"send_at" timestamp with time zone NOT NULL,
	"input" jsonb NOT NULL,
	"state" varchar(10) DEFAULT 'scheduled' NOT NULL,
	"error" varchar(40),
	"released_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "scheduled_messages_sender_msg_uq" ON "scheduled_messages" USING btree ("sender_id","message_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "scheduled_messages_due_idx" ON "scheduled_messages" USING btree ("state","send_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "scheduled_messages_chat_idx" ON "scheduled_messages" USING btree ("chat_id");--> statement-breakpoint
-- every chat that exists today counts as accepted (only new chats from strangers become requests)
ALTER TABLE "chat_members" ADD COLUMN IF NOT EXISTS "accepted" boolean DEFAULT true NOT NULL;
