CREATE TABLE "identity_keys" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"registration_id" integer NOT NULL,
	"identity_key" varchar(64) NOT NULL,
	"signed_pre_key_id" integer NOT NULL,
	"signed_pre_key" varchar(64) NOT NULL,
	"signed_pre_key_sig" varchar(128) NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "one_time_pre_keys" (
	"user_id" uuid NOT NULL,
	"key_id" integer NOT NULL,
	"public_key" varchar(64) NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "one_time_pre_keys_user_id_key_id_pk" PRIMARY KEY("user_id","key_id")
);
--> statement-breakpoint
CREATE TABLE "pending_messages" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"seq" bigint GENERATED ALWAYS AS IDENTITY (sequence name "pending_messages_seq_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"message_id" varchar(80) NOT NULL,
	"sender_id" uuid NOT NULL,
	"recipient_id" uuid NOT NULL,
	"chat_id" uuid NOT NULL,
	"type" varchar(8) NOT NULL,
	"body" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "relay_media" (
	"key" varchar(300) PRIMARY KEY NOT NULL,
	"uploader_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"purged_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "relay_media_recipients" (
	"key" varchar(300) NOT NULL,
	"user_id" uuid NOT NULL,
	"downloaded_at" timestamp with time zone,
	CONSTRAINT "relay_media_recipients_key_user_id_pk" PRIMARY KEY("key","user_id")
);
--> statement-breakpoint
ALTER TABLE "identity_keys" ADD CONSTRAINT "identity_keys_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "one_time_pre_keys" ADD CONSTRAINT "one_time_pre_keys_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pending_messages" ADD CONSTRAINT "pending_messages_sender_id_users_id_fk" FOREIGN KEY ("sender_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pending_messages" ADD CONSTRAINT "pending_messages_recipient_id_users_id_fk" FOREIGN KEY ("recipient_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pending_messages" ADD CONSTRAINT "pending_messages_chat_id_chats_id_fk" FOREIGN KEY ("chat_id") REFERENCES "public"."chats"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "relay_media" ADD CONSTRAINT "relay_media_uploader_id_users_id_fk" FOREIGN KEY ("uploader_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "relay_media_recipients" ADD CONSTRAINT "relay_media_recipients_key_relay_media_key_fk" FOREIGN KEY ("key") REFERENCES "public"."relay_media"("key") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "relay_media_recipients" ADD CONSTRAINT "relay_media_recipients_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "pending_messages_recipient_msg_uq" ON "pending_messages" USING btree ("recipient_id","sender_id","message_id");--> statement-breakpoint
CREATE INDEX "pending_messages_recipient_seq_idx" ON "pending_messages" USING btree ("recipient_id","seq");--> statement-breakpoint
CREATE INDEX "pending_messages_created_idx" ON "pending_messages" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "relay_media_created_idx" ON "relay_media" USING btree ("created_at");