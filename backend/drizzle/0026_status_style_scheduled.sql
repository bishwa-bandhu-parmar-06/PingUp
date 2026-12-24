-- Text status gradient/alignment, and statuses waiting to be posted later.
ALTER TABLE "statuses" ADD COLUMN IF NOT EXISTS "style" jsonb;--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "scheduled_statuses" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE cascade,
	"payload" jsonb NOT NULL,
	"publish_at" timestamp with time zone NOT NULL,
	"client_id" varchar(64),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "scheduled_statuses_user_client_uq" ON "scheduled_statuses" USING btree ("user_id","client_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "scheduled_statuses_publish_idx" ON "scheduled_statuses" USING btree ("publish_at");
