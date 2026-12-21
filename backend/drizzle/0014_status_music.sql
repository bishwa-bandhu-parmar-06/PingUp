-- A song on a photo / text status: the uploaded audio file, its title / artist and the part that plays.
ALTER TABLE "statuses" ADD COLUMN "music" jsonb;
