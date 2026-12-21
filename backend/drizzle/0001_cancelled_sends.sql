CREATE TABLE "cancelled_sends" (
	"user_id" uuid NOT NULL,
	"client_message_id" varchar(64) NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "cancelled_sends_user_id_client_message_id_pk" PRIMARY KEY("user_id","client_message_id")
);
--> statement-breakpoint
ALTER TABLE "cancelled_sends" ADD CONSTRAINT "cancelled_sends_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "cancelled_sends_created_idx" ON "cancelled_sends" USING btree ("created_at");