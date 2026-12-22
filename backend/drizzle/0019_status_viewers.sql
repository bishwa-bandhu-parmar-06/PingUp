-- Status privacy: each status keeps the audience it was posted to, so changing "My status" privacy
-- later doesn't affect updates already shared (only a block does). Null on older rows (current setting).
ALTER TABLE "statuses" ADD COLUMN IF NOT EXISTS "viewers" jsonb;
