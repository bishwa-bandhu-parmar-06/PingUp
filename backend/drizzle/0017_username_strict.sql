-- Usernames: one per person, compared lower-case. Lower-case any stray mixed-case rows first (skipping
-- one that would collide), then make the database refuse anything that isn't a normalised username.
UPDATE "users" u SET "username" = lower(u."username")
  WHERE u."username" <> lower(u."username")
    AND NOT EXISTS (SELECT 1 FROM "users" o WHERE o."username" = lower(u."username") AND o."id" <> u."id");--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_username_format_ck"
  CHECK ("username" = lower("username") AND char_length("username") BETWEEN 3 AND 24 AND "username" ~ '^[a-z0-9._]+$') NOT VALID;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "users_username_lower_uq" ON "users" (lower("username"));
