-- Communities: an announcement group plus linked groups (structure only; messages stay end-to-end encrypted).
CREATE TABLE IF NOT EXISTS "communities" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" varchar(50) NOT NULL,
	"description" varchar(512),
	"avatar_url" text,
	"created_by" uuid REFERENCES "users"("id") ON DELETE set null,
	"announcement_chat_id" uuid NOT NULL REFERENCES "chats"("id") ON DELETE cascade,
	"invite_code" varchar(24) NOT NULL,
	"admin_only_add_groups" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "communities_announcement_uq" ON "communities" USING btree ("announcement_chat_id");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "communities_invite_code_uq" ON "communities" USING btree ("invite_code");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "communities_created_by_idx" ON "communities" USING btree ("created_by");--> statement-breakpoint
ALTER TABLE "chats" ADD COLUMN IF NOT EXISTS "community_id" uuid REFERENCES "communities"("id") ON DELETE set null;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "chats_community_idx" ON "chats" USING btree ("community_id");
