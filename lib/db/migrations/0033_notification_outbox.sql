CREATE TABLE "domain_event" (
	"id" text PRIMARY KEY NOT NULL,
	"kind" text NOT NULL,
	"order_id" text NOT NULL,
	"version" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "event_order_version" UNIQUE("order_id","kind","version")
);
--> statement-breakpoint
CREATE TABLE "notification_delivery" (
	"id" text PRIMARY KEY NOT NULL,
	"event_id" text NOT NULL,
	"recipient_id" text NOT NULL,
	"channel" text NOT NULL,
	"mode" text NOT NULL,
	"status" text NOT NULL,
	"audience_hash" text,
	"locale" text NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"requeues" integer DEFAULT 0 NOT NULL,
	"next_attempt_at" timestamp with time zone DEFAULT now() NOT NULL,
	"lease_token" text,
	"lease_until" timestamp with time zone,
	"uncertain_since" timestamp with time zone,
	"last_error_code" text,
	"accepted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "delivery_once" UNIQUE("event_id","recipient_id","channel"),
	CONSTRAINT "delivery_channel" CHECK ("notification_delivery"."channel" in ('in_app','email')),
	CONSTRAINT "delivery_state" CHECK ("notification_delivery"."status" in ('pending','sending','sent','retry','dead','suppressed','simulated')),
	CONSTRAINT "delivery_lease" CHECK (("notification_delivery"."status" = 'sending' and "notification_delivery"."lease_token" is not null and "notification_delivery"."lease_until" is not null)
    or ("notification_delivery"."status" <> 'sending' and "notification_delivery"."lease_token" is null and "notification_delivery"."lease_until" is null))
);
--> statement-breakpoint
CREATE TABLE "notification_preference" (
	"user_id" text NOT NULL,
	"kind" text NOT NULL,
	"in_app" boolean DEFAULT true NOT NULL,
	"email" boolean DEFAULT true NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"email_version" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "notification_preference_user_id_kind_pk" PRIMARY KEY("user_id","kind")
);
--> statement-breakpoint
CREATE TABLE "notification_retry_audit" (
	"id" text PRIMARY KEY NOT NULL,
	"delivery_id" text NOT NULL,
	"actor_user_id" text,
	"error_code" text NOT NULL,
	"requeue" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "delivery_retry_once" UNIQUE("delivery_id","requeue")
);
--> statement-breakpoint
CREATE TABLE "notification_worker" (
	"mode" text PRIMARY KEY NOT NULL,
	"started_at" timestamp with time zone NOT NULL,
	"succeeded_at" timestamp with time zone,
	"failed_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "domain_event" ADD CONSTRAINT "domain_event_order_id_order_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."order"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_delivery" ADD CONSTRAINT "notification_delivery_event_id_domain_event_id_fk" FOREIGN KEY ("event_id") REFERENCES "public"."domain_event"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_delivery" ADD CONSTRAINT "notification_delivery_recipient_id_user_id_fk" FOREIGN KEY ("recipient_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_preference" ADD CONSTRAINT "notification_preference_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_retry_audit" ADD CONSTRAINT "notification_retry_audit_actor_user_id_user_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "delivery_due_idx" ON "notification_delivery" USING btree ("mode","next_attempt_at","id") WHERE "notification_delivery"."status" in ('pending','retry');--> statement-breakpoint
CREATE INDEX "delivery_lease_idx" ON "notification_delivery" USING btree ("mode","lease_until") WHERE "notification_delivery"."status" = 'sending';--> statement-breakpoint
CREATE INDEX "delivery_dead_idx" ON "notification_delivery" USING btree ("mode","id") WHERE "notification_delivery"."status" = 'dead';