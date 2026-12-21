-- WhatsApp-style group permissions: who can add members / share the invite, admin approval for
-- invite joins, unnamed groups, per-member tags, and the join-request queue.
ALTER TABLE "chats" ADD COLUMN IF NOT EXISTS "admin_only_add" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "chats" ADD COLUMN IF NOT EXISTS "admin_only_invite" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "chats" ADD COLUMN IF NOT EXISTS "approval_required" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "chats" ADD COLUMN IF NOT EXISTS "named" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "chat_members" ADD COLUMN IF NOT EXISTS "member_tag" varchar(30);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "group_join_requests" (
	"chat_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "group_join_requests_chat_id_user_id_pk" PRIMARY KEY("chat_id","user_id")
);--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "group_join_requests" ADD CONSTRAINT "group_join_requests_chat_id_chats_id_fk" FOREIGN KEY ("chat_id") REFERENCES "public"."chats"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null; END $$;--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "group_join_requests" ADD CONSTRAINT "group_join_requests_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null; END $$;
