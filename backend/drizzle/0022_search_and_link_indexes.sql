-- Indexes only: no data changes.
-- People search: exact e-mail (any case) and "@name…" prefixes no longer read every user.
CREATE INDEX IF NOT EXISTS "users_email_lower_idx" ON "users" (lower("email"));--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "users_username_prefix_idx" ON "users" ("username" varchar_pattern_ops);--> statement-breakpoint
-- Part of a name ("%ravi%") needs trigrams. Where the extension isn't available (the embedded dev / test
-- database) this is skipped and the search still works, just without the index.
DO $$ BEGIN
  CREATE EXTENSION IF NOT EXISTS pg_trgm;
  CREATE INDEX IF NOT EXISTS "users_name_trgm_idx" ON "users" USING gin (lower("name") gin_trgm_ops);
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'users_name_trgm_idx skipped: %', SQLERRM;
END $$;--> statement-breakpoint
-- Links to a user / message / poll option that had no index: deleting an account or a message had to read
-- these whole tables. (pending_messages is left out: it's written on every send and stays small.)
CREATE INDEX IF NOT EXISTS "message_receipts_user_idx" ON "message_receipts" ("user_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "message_reactions_user_idx" ON "message_reactions" ("user_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "message_hides_user_idx" ON "message_hides" ("user_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "media_downloads_user_idx" ON "media_downloads" ("user_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "starred_messages_message_idx" ON "starred_messages" ("message_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "poll_votes_user_idx" ON "poll_votes" ("user_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "poll_votes_option_idx" ON "poll_votes" ("option_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "status_views_viewer_idx" ON "status_views" ("viewer_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "status_audience_list_user_idx" ON "status_audience_list" ("user_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "status_close_friends_user_idx" ON "status_close_friends" ("user_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "status_mutes_muted_idx" ON "status_mutes" ("muted_user_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "privacy_exceptions_user_idx" ON "privacy_exceptions" ("user_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "group_join_requests_user_idx" ON "group_join_requests" ("user_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "relay_media_uploader_idx" ON "relay_media" ("uploader_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "relay_media_recipients_user_idx" ON "relay_media_recipients" ("user_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "reports_chat_idx" ON "reports" ("chat_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "chats_created_by_idx" ON "chats" ("created_by");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "call_events_link_idx" ON "call_events" ("link_code");
