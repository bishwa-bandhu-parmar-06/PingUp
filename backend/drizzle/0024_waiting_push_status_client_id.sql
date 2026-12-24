-- Waiting messages still owed a notification (null on older rows), and the phone's own id for a status post.
ALTER TABLE "pending_messages" ADD COLUMN IF NOT EXISTS "push_kind" varchar(8);--> statement-breakpoint
ALTER TABLE "statuses" ADD COLUMN IF NOT EXISTS "client_id" varchar(64);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "statuses_user_client_uq" ON "statuses" USING btree ("user_id","client_id");
