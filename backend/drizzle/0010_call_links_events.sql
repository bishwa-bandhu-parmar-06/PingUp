-- Calls tab (WhatsApp): call links (with "require approval to join"), scheduled call events and guests.
CREATE TABLE IF NOT EXISTS "call_links" (
	"code" varchar(24) PRIMARY KEY NOT NULL,
	"creator_id" uuid NOT NULL,
	"media" "call_media" DEFAULT 'video' NOT NULL,
	"require_approval" boolean DEFAULT false NOT NULL,
	"revoked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "call_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"host_id" uuid NOT NULL,
	"title" varchar(100) NOT NULL,
	"description" varchar(1024),
	"cover" text,
	"starts_at" timestamp with time zone NOT NULL,
	"ends_at" timestamp with time zone NOT NULL,
	"link_code" varchar(24) NOT NULL,
	"reminder_minutes" integer,
	"cancelled_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "call_event_guests" (
	"event_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"going" boolean,
	CONSTRAINT "call_event_guests_event_id_user_id_pk" PRIMARY KEY("event_id","user_id")
);--> statement-breakpoint
ALTER TABLE "call_links" ADD CONSTRAINT "call_links_creator_id_users_id_fk" FOREIGN KEY ("creator_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "call_events" ADD CONSTRAINT "call_events_host_id_users_id_fk" FOREIGN KEY ("host_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "call_events" ADD CONSTRAINT "call_events_link_code_call_links_code_fk" FOREIGN KEY ("link_code") REFERENCES "public"."call_links"("code") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "call_event_guests" ADD CONSTRAINT "call_event_guests_event_id_call_events_id_fk" FOREIGN KEY ("event_id") REFERENCES "public"."call_events"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "call_event_guests" ADD CONSTRAINT "call_event_guests_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "call_links_creator_idx" ON "call_links" USING btree ("creator_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "call_events_host_idx" ON "call_events" USING btree ("host_id","starts_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "call_event_guests_user_idx" ON "call_event_guests" USING btree ("user_id");
