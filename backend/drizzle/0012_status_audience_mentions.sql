-- Status composer: post to "Close friends" only, and mention (@) people in a status.
ALTER TABLE "statuses" ADD COLUMN IF NOT EXISTS "audience" varchar(16) DEFAULT 'contacts' NOT NULL;--> statement-breakpoint
ALTER TABLE "statuses" ADD COLUMN IF NOT EXISTS "mentions" jsonb;--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "status_close_friends" (
	"owner_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	CONSTRAINT "status_close_friends_owner_id_user_id_pk" PRIMARY KEY("owner_id","user_id")
);--> statement-breakpoint
ALTER TABLE "status_close_friends" ADD CONSTRAINT "status_close_friends_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "status_close_friends" ADD CONSTRAINT "status_close_friends_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
