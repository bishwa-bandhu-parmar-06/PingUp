ALTER TABLE "statuses" ADD COLUMN "overlay" jsonb;--> statement-breakpoint
ALTER TABLE "statuses" ADD COLUMN "allow_share" boolean DEFAULT false NOT NULL;
