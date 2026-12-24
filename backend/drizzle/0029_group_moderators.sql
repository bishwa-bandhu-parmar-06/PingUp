-- Group moderators: remove members, delete messages for everyone, answer join requests.
ALTER TYPE "public"."member_role" ADD VALUE IF NOT EXISTS 'moderator';
