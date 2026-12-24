-- Opt-in crash reports (scrubbed on the phone), deleted after 30 days and with the account.
CREATE TABLE IF NOT EXISTS "crash_reports" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE cascade,
	"kind" varchar(24) NOT NULL,
	"error_name" varchar(200) NOT NULL,
	"frames" jsonb NOT NULL,
	"app_version" varchar(40) NOT NULL,
	"os_version" varchar(40) NOT NULL,
	"device_model" varchar(80) NOT NULL,
	"happened_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "crash_reports_created_idx" ON "crash_reports" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "crash_reports_user_idx" ON "crash_reports" USING btree ("user_id");
