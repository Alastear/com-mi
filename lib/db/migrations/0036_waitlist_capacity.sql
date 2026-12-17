CREATE TABLE "waitlist_entry" (
	"id" text PRIMARY KEY NOT NULL,
	"creator_page_id" text NOT NULL,
	"service_id" text NOT NULL,
	"client_user_id" text NOT NULL,
	"mode" text NOT NULL,
	"consent_version" integer NOT NULL,
	"joined_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ended_at" timestamp with time zone,
	"email_hash" text,
	"email_confirmed_at" timestamp with time zone,
	CONSTRAINT "waitlist_mode" CHECK ("waitlist_entry"."mode" in ('sandbox','resend'))
);
--> statement-breakpoint
CREATE TABLE "waitlist_invitation" (
	"id" text PRIMARY KEY NOT NULL,
	"opening_id" text NOT NULL,
	"entry_id" text NOT NULL,
	"client_user_id" text NOT NULL,
	"slot" integer NOT NULL,
	"issued_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"released_at" timestamp with time zone,
	"claimed_at" timestamp with time zone,
	"order_id" text,
	CONSTRAINT "waitlist_invitation_entry_id_unique" UNIQUE("entry_id"),
	CONSTRAINT "waitlist_invitation_order_id_unique" UNIQUE("order_id"),
	CONSTRAINT "waitlist_one_invite" UNIQUE("opening_id","client_user_id"),
	CONSTRAINT "waitlist_slot" CHECK ("waitlist_invitation"."slot" between 1 and 20),
	CONSTRAINT "waitlist_claim" CHECK (("waitlist_invitation"."claimed_at" is null or ("waitlist_invitation"."released_at" is null and "waitlist_invitation"."claimed_at" < "waitlist_invitation"."expires_at"))
    and ("waitlist_invitation"."order_id" is null or "waitlist_invitation"."claimed_at" is not null))
);
--> statement-breakpoint
CREATE TABLE "waitlist_opening" (
	"id" text PRIMARY KEY NOT NULL,
	"creator_page_id" text NOT NULL,
	"service_id" text NOT NULL,
	"owner_user_id" text NOT NULL,
	"audience_hash" text NOT NULL,
	"capacity" integer NOT NULL,
	"ttl_hours" integer NOT NULL,
	"opened_at" timestamp with time zone DEFAULT now() NOT NULL,
	"closed_at" timestamp with time zone,
	CONSTRAINT "waitlist_round_limits" CHECK ("waitlist_opening"."capacity" between 1 and 20 and "waitlist_opening"."ttl_hours" in (24,48,72))
);
--> statement-breakpoint
ALTER TABLE "domain_event" ALTER COLUMN "order_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "domain_event" ADD COLUMN "entry_id" text;--> statement-breakpoint
ALTER TABLE "waitlist_entry" ADD CONSTRAINT "waitlist_entry_creator_page_id_creator_page_id_fk" FOREIGN KEY ("creator_page_id") REFERENCES "public"."creator_page"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "waitlist_entry" ADD CONSTRAINT "waitlist_entry_service_id_service_id_fk" FOREIGN KEY ("service_id") REFERENCES "public"."service"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "waitlist_entry" ADD CONSTRAINT "waitlist_entry_client_user_id_user_id_fk" FOREIGN KEY ("client_user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "waitlist_invitation" ADD CONSTRAINT "waitlist_invitation_opening_id_waitlist_opening_id_fk" FOREIGN KEY ("opening_id") REFERENCES "public"."waitlist_opening"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "waitlist_invitation" ADD CONSTRAINT "waitlist_invitation_entry_id_waitlist_entry_id_fk" FOREIGN KEY ("entry_id") REFERENCES "public"."waitlist_entry"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "waitlist_invitation" ADD CONSTRAINT "waitlist_invitation_client_user_id_user_id_fk" FOREIGN KEY ("client_user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "waitlist_invitation" ADD CONSTRAINT "waitlist_invitation_order_id_order_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."order"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "waitlist_opening" ADD CONSTRAINT "waitlist_opening_creator_page_id_creator_page_id_fk" FOREIGN KEY ("creator_page_id") REFERENCES "public"."creator_page"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "waitlist_opening" ADD CONSTRAINT "waitlist_opening_service_id_service_id_fk" FOREIGN KEY ("service_id") REFERENCES "public"."service"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "waitlist_opening" ADD CONSTRAINT "waitlist_opening_owner_user_id_user_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "waitlist_active_once" ON "waitlist_entry" USING btree ("service_id","client_user_id") WHERE "waitlist_entry"."ended_at" is null;--> statement-breakpoint
CREATE INDEX "waitlist_fifo_idx" ON "waitlist_entry" USING btree ("service_id","joined_at","id") WHERE "waitlist_entry"."ended_at" is null;--> statement-breakpoint
CREATE INDEX "waitlist_client_idx" ON "waitlist_entry" USING btree ("client_user_id","joined_at") WHERE "waitlist_entry"."ended_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "waitlist_one_slot" ON "waitlist_invitation" USING btree ("opening_id","slot") WHERE "waitlist_invitation"."released_at" is null;--> statement-breakpoint
CREATE INDEX "waitlist_due_idx" ON "waitlist_invitation" USING btree ("expires_at","opening_id") WHERE "waitlist_invitation"."released_at" is null and "waitlist_invitation"."claimed_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "waitlist_one_round" ON "waitlist_opening" USING btree ("service_id") WHERE "waitlist_opening"."closed_at" is null;--> statement-breakpoint
CREATE INDEX "waitlist_round_idx" ON "waitlist_opening" USING btree ("creator_page_id","service_id","opened_at");--> statement-breakpoint
ALTER TABLE "domain_event" ADD CONSTRAINT "domain_event_entry_id_waitlist_entry_id_fk" FOREIGN KEY ("entry_id") REFERENCES "public"."waitlist_entry"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "domain_event" ADD CONSTRAINT "event_entry_version" UNIQUE("entry_id","kind","version");--> statement-breakpoint
ALTER TABLE "domain_event" ADD CONSTRAINT "event_subject" CHECK (("domain_event"."order_id" is not null and "domain_event"."entry_id" is null) or
    ("domain_event"."entry_id" is not null and "domain_event"."order_id" is null and "domain_event"."kind" in ('waitlist_confirm','waitlist_invited')));
--> statement-breakpoint
-- A rejected claim must abort the whole Neon HTTP batch (including the order).
CREATE FUNCTION require_waitlist_claim(claimed text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF claimed IS NULL THEN
    RAISE EXCEPTION 'Waitlist invitation unavailable' USING ERRCODE = 'PWT01';
  END IF;
END; $$;
--> statement-breakpoint
-- Closing and reopening between two worker ticks must not revive a reservation.
-- End pending email confirmations too, without cancelling any submitted order.
CREATE FUNCTION close_waitlist_rounds() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_TABLE_NAME = 'creator_page' THEN
    UPDATE waitlist_opening SET closed_at = statement_timestamp()
      WHERE creator_page_id = NEW.id AND closed_at IS NULL;
    UPDATE waitlist_entry SET email_hash = NULL
      WHERE creator_page_id = NEW.id AND ended_at IS NULL AND email_confirmed_at IS NULL;
  ELSIF TG_TABLE_NAME = 'service' THEN
    UPDATE waitlist_opening SET closed_at = statement_timestamp()
      WHERE service_id = NEW.id AND closed_at IS NULL;
    UPDATE waitlist_entry SET email_hash = NULL
      WHERE service_id = NEW.id AND ended_at IS NULL AND email_confirmed_at IS NULL;
  ELSE
    UPDATE waitlist_opening SET closed_at = statement_timestamp()
      WHERE owner_user_id = NEW.id AND closed_at IS NULL;
    UPDATE waitlist_entry SET ended_at = statement_timestamp(), email_hash = NULL
      WHERE client_user_id = NEW.id AND ended_at IS NULL;
    UPDATE waitlist_entry SET email_hash = NULL
      WHERE creator_page_id IN (SELECT id FROM creator_page WHERE user_id = NEW.id)
        AND ended_at IS NULL AND email_confirmed_at IS NULL;
  END IF;
  RETURN NULL;
END; $$;
--> statement-breakpoint
CREATE TRIGGER waitlist_shop_closed AFTER UPDATE OF status,is_published,suspended_at,user_id ON creator_page
FOR EACH ROW WHEN (OLD.status = 'waitlist' AND (NEW.status <> 'waitlist' OR NOT NEW.is_published
  OR NEW.suspended_at IS NOT NULL OR NEW.user_id <> OLD.user_id)) EXECUTE FUNCTION close_waitlist_rounds();
--> statement-breakpoint
CREATE TRIGGER waitlist_menu_closed AFTER UPDATE OF is_active,deleted_at ON service
FOR EACH ROW WHEN (NOT NEW.is_active OR NEW.deleted_at IS NOT NULL) EXECUTE FUNCTION close_waitlist_rounds();
--> statement-breakpoint
CREATE TRIGGER waitlist_account_closed AFTER UPDATE OF suspended_at ON "user"
FOR EACH ROW WHEN (NEW.suspended_at IS NOT NULL) EXECUTE FUNCTION close_waitlist_rounds();
