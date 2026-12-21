ALTER TABLE "users" ALTER COLUMN "mobile" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "users" ALTER COLUMN "password_hash" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "mobile_hash" varchar(64);--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "google_id" varchar(64);--> statement-breakpoint
CREATE UNIQUE INDEX "users_mobile_hash_uq" ON "users" USING btree ("mobile_hash");--> statement-breakpoint
CREATE UNIQUE INDEX "users_google_id_uq" ON "users" USING btree ("google_id");--> statement-breakpoint
-- Backfill: existing users get their contact-sync hash (sha256 of the stored E.164 number, hex)
UPDATE "users" SET "mobile_hash" = encode(sha256(convert_to("mobile", 'UTF8')), 'hex') WHERE "mobile" IS NOT NULL AND "mobile_hash" IS NULL;
