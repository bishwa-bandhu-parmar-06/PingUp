-- Status privacy keeps both lists (WhatsApp-style): "My contacts except…" and "Only share with…".
-- Existing rows belong to whichever of the two the owner uses now; a list under "My contacts" was unused.
ALTER TABLE "status_audience_list" ADD COLUMN "kind" varchar(8) DEFAULT 'except' NOT NULL;--> statement-breakpoint
UPDATE "status_audience_list" SET "kind" = 'only' WHERE "owner_id" IN (SELECT "id" FROM "users" WHERE "status_audience" = 'only');--> statement-breakpoint
ALTER TABLE "status_audience_list" DROP CONSTRAINT "status_audience_list_owner_id_user_id_pk";--> statement-breakpoint
ALTER TABLE "status_audience_list" ADD CONSTRAINT "status_audience_list_owner_id_user_id_kind_pk" PRIMARY KEY("owner_id","user_id","kind");
