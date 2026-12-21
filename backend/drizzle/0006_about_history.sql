CREATE TABLE IF NOT EXISTS "user_about_history" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"text" varchar(200) NOT NULL,
	"used_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "user_about_history" ADD CONSTRAINT "user_about_history_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "user_about_history_uq" ON "user_about_history" USING btree ("user_id","text");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "user_about_history_recent" ON "user_about_history" USING btree ("user_id","used_at");--> statement-breakpoint
-- everyone's current About starts their history
INSERT INTO "user_about_history" ("user_id", "text", "used_at")
SELECT "id", "about", COALESCE("updated_at", now()) FROM "users" WHERE "about" IS NOT NULL AND btrim("about") <> ''
ON CONFLICT DO NOTHING;
