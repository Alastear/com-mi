CREATE TABLE "discord_bucket" (
	"bucket" text PRIMARY KEY NOT NULL,
	"token" text NOT NULL,
	"until" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "discord_connection" (
	"id" text PRIMARY KEY NOT NULL,
	"creator_page_id" text NOT NULL,
	"owner_user_id" text NOT NULL,
	"mode" text NOT NULL,
	"encrypted_target" text NOT NULL,
	"key_version" integer NOT NULL,
	"suffix" text NOT NULL,
	"bucket" text NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"verified_at" timestamp with time zone,
	"enabled" boolean DEFAULT false NOT NULL,
	"last_success_at" timestamp with time zone,
	"last_error_code" text,
	CONSTRAINT "discord_connection_creator_page_id_unique" UNIQUE("creator_page_id"),
	CONSTRAINT "discord_mode" CHECK ("discord_connection"."mode" in ('sandbox','discord')),
	CONSTRAINT "discord_verified" CHECK (not "discord_connection"."enabled" or "discord_connection"."verified_at" is not null)
);
--> statement-breakpoint
ALTER TABLE "notification_delivery" DROP CONSTRAINT "delivery_channel";--> statement-breakpoint
ALTER TABLE "discord_connection" ADD CONSTRAINT "discord_connection_creator_page_id_creator_page_id_fk" FOREIGN KEY ("creator_page_id") REFERENCES "public"."creator_page"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "discord_connection" ADD CONSTRAINT "discord_connection_owner_user_id_user_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_delivery" ADD CONSTRAINT "delivery_channel" CHECK ("notification_delivery"."channel" in ('in_app','email','discord'));