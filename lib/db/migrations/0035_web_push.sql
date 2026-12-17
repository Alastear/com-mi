CREATE TABLE "push_subscription" (
	"id" text PRIMARY KEY NOT NULL,
	"session_id" text NOT NULL,
	"owner_user_id" text NOT NULL,
	"creator_page_id" text NOT NULL,
	"slot" integer NOT NULL,
	"mode" text NOT NULL,
	"endpoint_hash" text NOT NULL,
	"encrypted_target" text NOT NULL,
	"key_version" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_success_at" timestamp with time zone,
	"last_error_code" text,
	CONSTRAINT "push_subscription_session_id_unique" UNIQUE("session_id"),
	CONSTRAINT "push_subscription_endpoint_hash_unique" UNIQUE("endpoint_hash"),
	CONSTRAINT "push_owner_slot" UNIQUE("owner_user_id","slot"),
	CONSTRAINT "push_mode" CHECK ("push_subscription"."mode" in ('sandbox','web_push')),
	CONSTRAINT "push_slot" CHECK ("push_subscription"."slot" between 1 and 5)
);
--> statement-breakpoint
ALTER TABLE "notification_delivery" DROP CONSTRAINT "delivery_once";--> statement-breakpoint
ALTER TABLE "notification_delivery" DROP CONSTRAINT "delivery_channel";--> statement-breakpoint
ALTER TABLE "push_subscription" ADD CONSTRAINT "push_subscription_session_id_session_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."session"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "push_subscription" ADD CONSTRAINT "push_subscription_owner_user_id_user_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "push_subscription" ADD CONSTRAINT "push_subscription_creator_page_id_creator_page_id_fk" FOREIGN KEY ("creator_page_id") REFERENCES "public"."creator_page"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "delivery_single_once" ON "notification_delivery" USING btree ("event_id","recipient_id","channel") WHERE "notification_delivery"."channel" <> 'web_push';--> statement-breakpoint
CREATE UNIQUE INDEX "delivery_push_once" ON "notification_delivery" USING btree ("event_id","recipient_id","audience_hash") WHERE "notification_delivery"."channel" = 'web_push';--> statement-breakpoint
ALTER TABLE "notification_delivery" ADD CONSTRAINT "delivery_channel" CHECK ("notification_delivery"."channel" in ('in_app','email','discord') or ("notification_delivery"."channel" = 'web_push' and "notification_delivery"."audience_hash" is not null));