-- Password-login lockouts survive a server restart: keyed by a SHA-256 of the normalised identifier
-- (never the email / number itself), so the table reveals nothing about who tried to log in.
CREATE TABLE IF NOT EXISTS "login_lockouts" (
  "key_hash" varchar(64) PRIMARY KEY NOT NULL,
  "failures" integer NOT NULL,
  "first_at" timestamp with time zone NOT NULL,
  "locked_until" timestamp with time zone
);
