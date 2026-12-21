-- Text statuses: the typeface the app draws them in (one of STATUS_FONTS; null = the default).
ALTER TABLE "statuses" ADD COLUMN IF NOT EXISTS "font" varchar(16);
