-- "My contacts" privacy: a direct chat makes someone MY contact only once I opened it or wrote in it.
-- Before this, a stranger could open a chat with me alone and count as my contact.
ALTER TABLE "chat_members" ADD COLUMN IF NOT EXISTS "engaged_at" timestamp with time zone;--> statement-breakpoint
-- existing chats: whoever opened the chat, sent a message kept on the server, or picked the other person
-- as a close friend / status audience. Anyone else is marked again with their next message.
UPDATE "chat_members" m SET "engaged_at" = m."joined_at"
FROM "chats" c
WHERE c."id" = m."chat_id" AND c."type" = 'direct' AND m."engaged_at" IS NULL AND (
  c."created_by" = m."user_id"
  OR EXISTS (SELECT 1 FROM "messages" x WHERE x."chat_id" = m."chat_id" AND x."sender_id" = m."user_id")
  OR EXISTS (SELECT 1 FROM "status_close_friends" f JOIN "chat_members" o ON o."user_id" = f."user_id" AND o."chat_id" = m."chat_id" WHERE f."owner_id" = m."user_id")
  OR EXISTS (SELECT 1 FROM "status_audience_list" a JOIN "chat_members" o ON o."user_id" = a."user_id" AND o."chat_id" = m."chat_id" WHERE a."owner_id" = m."user_id" AND a."kind" = 'only')
);--> statement-breakpoint
-- a code to the current address, proving who is asking before the email changes
ALTER TYPE "otp_purpose" ADD VALUE IF NOT EXISTS 'email_proof';
