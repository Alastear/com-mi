CREATE TABLE "auction" (
	"id" text PRIMARY KEY NOT NULL,
	"listing_id" text NOT NULL,
	"revision" integer NOT NULL,
	"owner_user_id" text NOT NULL,
	"terms" jsonb NOT NULL,
	"policy" integer DEFAULT 1 NOT NULL,
	"step_cents" integer NOT NULL,
	"offered_bid_id" text,
	"opened_at" timestamp with time zone NOT NULL,
	"original_ends_at" timestamp with time zone NOT NULL,
	"ends_at" timestamp with time zone NOT NULL,
	"version" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "auction_offered_bid_id_unique" UNIQUE("offered_bid_id"),
	CONSTRAINT "auction_round" UNIQUE("listing_id","revision"),
	CONSTRAINT "auction_rules" CHECK ("auction"."policy"=1 and "auction"."step_cents" between 100 and 100000000 and "auction"."step_cents"%100=0
    and "auction"."version" between 0 and 1000000 and "auction"."original_ends_at">"auction"."opened_at"
    and "auction"."ends_at" between "auction"."original_ends_at" and "auction"."original_ends_at"+interval '30 minutes')
);
--> statement-breakpoint
CREATE TABLE "auction_report" (
	"id" text PRIMARY KEY NOT NULL,
	"auction_id" text NOT NULL,
	"user_id" text NOT NULL,
	"reason" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "auction_report_once" UNIQUE("auction_id","user_id")
);
--> statement-breakpoint
CREATE TABLE "auction_resolution" (
	"auction_id" text PRIMARY KEY NOT NULL,
	"outcome" text NOT NULL,
	"bid_id" text,
	"order_id" text,
	"closed_at" timestamp with time zone NOT NULL,
	CONSTRAINT "auction_resolution_bid_id_unique" UNIQUE("bid_id"),
	CONSTRAINT "auction_resolution_order_id_unique" UNIQUE("order_id"),
	CONSTRAINT "auction_result" CHECK (("auction_resolution"."outcome"='won' and "auction_resolution"."bid_id" is not null and "auction_resolution"."order_id" is not null)
    or ("auction_resolution"."outcome" in ('empty','cancelled','blocked','lapsed') and "auction_resolution"."bid_id" is null and "auction_resolution"."order_id" is null))
);
--> statement-breakpoint
CREATE TABLE "bid" (
	"id" text PRIMARY KEY NOT NULL,
	"auction_id" text NOT NULL,
	"client_user_id" text NOT NULL,
	"request_id" text NOT NULL,
	"amount_cents" integer NOT NULL,
	"version" integer NOT NULL,
	"result" text NOT NULL,
	"placed_at" timestamp with time zone NOT NULL,
	"ends_at" timestamp with time zone NOT NULL,
	CONSTRAINT "bid_retry" UNIQUE("client_user_id","request_id"),
	CONSTRAINT "bid_amount" CHECK ("bid"."amount_cents" between 100 and 100000000 and "bid"."amount_cents"%100=0),
	CONSTRAINT "bid_result" CHECK ("bid"."result" in ('accepted','closed','low','changed','leading','unavailable','rate'))
);
--> statement-breakpoint
ALTER TABLE "domain_event" DROP CONSTRAINT "event_subject";--> statement-breakpoint
ALTER TABLE "listing" DROP CONSTRAINT "listing_status";--> statement-breakpoint
ALTER TABLE "domain_event" ADD COLUMN "auction_id" text;--> statement-breakpoint
ALTER TABLE "auction" ADD CONSTRAINT "auction_owner_user_id_user_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "auction" ADD CONSTRAINT "auction_offered_bid_id_bid_id_fk" FOREIGN KEY ("offered_bid_id") REFERENCES "public"."bid"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "auction" ADD CONSTRAINT "auction_contract" FOREIGN KEY ("listing_id","revision") REFERENCES "public"."listing_version"("listing_id","revision") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "auction_report" ADD CONSTRAINT "auction_report_auction_id_auction_id_fk" FOREIGN KEY ("auction_id") REFERENCES "public"."auction"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "auction_report" ADD CONSTRAINT "auction_report_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "auction_resolution" ADD CONSTRAINT "auction_resolution_auction_id_auction_id_fk" FOREIGN KEY ("auction_id") REFERENCES "public"."auction"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "auction_resolution" ADD CONSTRAINT "auction_resolution_bid_id_bid_id_fk" FOREIGN KEY ("bid_id") REFERENCES "public"."bid"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "auction_resolution" ADD CONSTRAINT "auction_resolution_order_id_order_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."order"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bid" ADD CONSTRAINT "bid_auction_id_auction_id_fk" FOREIGN KEY ("auction_id") REFERENCES "public"."auction"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bid" ADD CONSTRAINT "bid_client_user_id_user_id_fk" FOREIGN KEY ("client_user_id") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "auction_due" ON "auction" USING btree ("ends_at","id");--> statement-breakpoint
CREATE UNIQUE INDEX "bid_position" ON "bid" USING btree ("auction_id","version") WHERE "bid"."result"='accepted';--> statement-breakpoint
CREATE INDEX "bid_participant" ON "bid" USING btree ("client_user_id","auction_id","version") WHERE "bid"."result"='accepted';--> statement-breakpoint
ALTER TABLE "domain_event" ADD CONSTRAINT "domain_event_auction_id_auction_id_fk" FOREIGN KEY ("auction_id") REFERENCES "public"."auction"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "domain_event" ADD CONSTRAINT "event_auction_version" UNIQUE("auction_id","kind","version");--> statement-breakpoint
ALTER TABLE "domain_event" ADD CONSTRAINT "event_subject" CHECK (num_nonnulls("domain_event"."order_id","domain_event"."entry_id","domain_event"."auction_id")=1 and
    ("domain_event"."order_id" is not null or ("domain_event"."entry_id" is not null and "domain_event"."kind" in ('waitlist_confirm','waitlist_invited'))
      or ("domain_event"."auction_id" is not null and "domain_event"."kind" in ('auction_bid','auction_ending','auction_offered','auction_closed'))));--> statement-breakpoint
ALTER TABLE "listing" ADD CONSTRAINT "listing_status" CHECK ("listing"."status" in ('draft','published','paused','archived','auction'));
--> statement-breakpoint
CREATE FUNCTION protect_auction_history() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Auction history is append-only';
END; $$;
--> statement-breakpoint
CREATE TRIGGER bid_immutable BEFORE UPDATE OR DELETE ON bid
  FOR EACH ROW EXECUTE FUNCTION protect_auction_history();
--> statement-breakpoint
CREATE TRIGGER resolution_immutable BEFORE UPDATE OR DELETE ON auction_resolution
  FOR EACH ROW EXECUTE FUNCTION protect_auction_history();
--> statement-breakpoint
-- Only a newly accepted ledger entry can advance the clock. In particular,
-- replaying an INSERT ... ON CONFLICT DO NOTHING cannot extend a round.
CREATE FUNCTION guard_auction_clock() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (to_jsonb(NEW)-'ends_at'-'version') IS DISTINCT FROM (to_jsonb(OLD)-'ends_at'-'version')
     OR NEW.version<>OLD.version+1 OR OLD.offered_bid_id IS NOT NULL
     OR EXISTS (SELECT 1 FROM auction_resolution WHERE auction_id=OLD.id)
     OR NOT EXISTS (SELECT 1 FROM bid WHERE auction_id=OLD.id AND version=NEW.version
       AND result='accepted' AND placed_at<OLD.ends_at AND ends_at=NEW.ends_at
       AND ends_at=least(OLD.original_ends_at+interval '30 minutes',
                         greatest(OLD.ends_at,placed_at+interval '2 minutes'))) THEN
    RAISE EXCEPTION 'Invalid auction change';
  END IF;
  RETURN NEW;
END; $$;
--> statement-breakpoint
CREATE TRIGGER auction_clock BEFORE UPDATE ON auction
  FOR EACH ROW EXECUTE FUNCTION guard_auction_clock();
--> statement-breakpoint
CREATE FUNCTION advance_auction() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE auction SET version=NEW.version,ends_at=NEW.ends_at
    WHERE id=NEW.auction_id AND version=NEW.version-1;
  IF NOT FOUND THEN RAISE EXCEPTION 'Auction changed'; END IF;
  RETURN NULL;
END; $$;
--> statement-breakpoint
CREATE TRIGGER auction_advance AFTER INSERT ON bid FOR EACH ROW
  WHEN (NEW.result='accepted') EXECUTE FUNCTION advance_auction();
