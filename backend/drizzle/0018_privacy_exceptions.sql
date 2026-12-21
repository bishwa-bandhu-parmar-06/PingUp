-- Settings › Privacy (WhatsApp-style): "My contacts except…" for last seen / profile photo / About /
-- groups, who can see when I'm online, and who can add me to groups.
ALTER TABLE "users" ALTER COLUMN "privacy_last_seen" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "users" ALTER COLUMN "privacy_last_seen" TYPE varchar(16) USING "privacy_last_seen"::text;--> statement-breakpoint
ALTER TABLE "users" ALTER COLUMN "privacy_last_seen" SET DEFAULT 'contacts';--> statement-breakpoint
ALTER TABLE "users" ALTER COLUMN "privacy_avatar" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "users" ALTER COLUMN "privacy_avatar" TYPE varchar(16) USING "privacy_avatar"::text;--> statement-breakpoint
ALTER TABLE "users" ALTER COLUMN "privacy_avatar" SET DEFAULT 'everyone';--> statement-breakpoint
ALTER TABLE "users" ALTER COLUMN "privacy_about" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "users" ALTER COLUMN "privacy_about" TYPE varchar(16) USING "privacy_about"::text;--> statement-breakpoint
ALTER TABLE "users" ALTER COLUMN "privacy_about" SET DEFAULT 'contacts';--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "privacy_online" varchar(16) DEFAULT 'everyone' NOT NULL;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "privacy_groups" varchar(16) DEFAULT 'everyone' NOT NULL;--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "privacy_exceptions" (
	"owner_id" uuid NOT NULL,
	"setting" varchar(16) NOT NULL,
	"user_id" uuid NOT NULL,
	CONSTRAINT "privacy_exceptions_owner_id_setting_user_id_pk" PRIMARY KEY("owner_id","setting","user_id")
);--> statement-breakpoint
ALTER TABLE "privacy_exceptions" ADD CONSTRAINT "privacy_exceptions_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "privacy_exceptions" ADD CONSTRAINT "privacy_exceptions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
