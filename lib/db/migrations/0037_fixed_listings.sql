CREATE TABLE "listing" (
	"id" text PRIMARY KEY NOT NULL,
	"creator_page_id" text NOT NULL,
	"kind" text NOT NULL,
	"slots" integer NOT NULL,
	"status" text NOT NULL,
	"revision" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "listing_stock" CHECK (("listing"."kind"='adopt' and "listing"."slots"=1) or ("listing"."kind"='ych' and "listing"."slots" between 1 and 20)),
	CONSTRAINT "listing_status" CHECK ("listing"."status" in ('draft','published','paused','archived'))
);
--> statement-breakpoint
CREATE TABLE "listing_reservation" (
	"order_id" text PRIMARY KEY NOT NULL,
	"listing_id" text NOT NULL,
	"revision" integer NOT NULL,
	"client_user_id" text NOT NULL,
	"request_id" text NOT NULL,
	"slot" integer NOT NULL,
	"reserved_at" timestamp with time zone NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"released_at" timestamp with time zone,
	"sold_at" timestamp with time zone,
	CONSTRAINT "listing_retry" UNIQUE("client_user_id","request_id"),
	CONSTRAINT "listing_hold" CHECK ("listing_reservation"."slot" between 1 and 20 and "listing_reservation"."expires_at">"listing_reservation"."reserved_at" and ("listing_reservation"."released_at" is null or "listing_reservation"."sold_at" is null))
);
--> statement-breakpoint
CREATE TABLE "listing_version" (
	"listing_id" text NOT NULL,
	"revision" integer NOT NULL,
	"title" text NOT NULL,
	"description" text NOT NULL,
	"rights" text NOT NULL,
	"cover_media_id" text NOT NULL,
	"currency" text NOT NULL,
	"price_cents" integer NOT NULL,
	"delivery_days" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "listing_revision" UNIQUE("listing_id","revision"),
	CONSTRAINT "listing_quote" CHECK ("listing_version"."price_cents" between 100 and 100000000 and "listing_version"."price_cents"%100=0 and "listing_version"."delivery_days" between 1 and 365)
);
--> statement-breakpoint
ALTER TABLE "listing" ADD CONSTRAINT "listing_creator_page_id_creator_page_id_fk" FOREIGN KEY ("creator_page_id") REFERENCES "public"."creator_page"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "listing_reservation" ADD CONSTRAINT "listing_reservation_order_id_order_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."order"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "listing_reservation" ADD CONSTRAINT "listing_reservation_client_user_id_user_id_fk" FOREIGN KEY ("client_user_id") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "listing_reservation" ADD CONSTRAINT "listing_contract" FOREIGN KEY ("listing_id","revision") REFERENCES "public"."listing_version"("listing_id","revision") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "listing_version" ADD CONSTRAINT "listing_version_listing_id_listing_id_fk" FOREIGN KEY ("listing_id") REFERENCES "public"."listing"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "listing_shop_idx" ON "listing" USING btree ("creator_page_id","status","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "listing_live_slot" ON "listing_reservation" USING btree ("listing_id","slot") WHERE "listing_reservation"."released_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "listing_live_client" ON "listing_reservation" USING btree ("listing_id","client_user_id") WHERE "listing_reservation"."released_at" is null;--> statement-breakpoint
CREATE INDEX "listing_expiry_idx" ON "listing_reservation" USING btree ("expires_at") WHERE "listing_reservation"."released_at" is null and "listing_reservation"."sold_at" is null;--> statement-breakpoint
CREATE INDEX "listing_cover_idx" ON "listing_version" USING btree ("cover_media_id");
--> statement-breakpoint
-- A published revision is a contract, including after its listing is archived.
CREATE FUNCTION protect_listing_version() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  -- Allow parent cleanup for unsold drafts. The reservation FK still blocks
  -- the entire cascade if any revision was ever attached to an order.
  IF TG_OP='DELETE' AND NOT EXISTS (SELECT 1 FROM listing WHERE id=OLD.listing_id) THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'Listing revisions are append-only';
END; $$;
--> statement-breakpoint
CREATE TRIGGER listing_immutable BEFORE UPDATE OR DELETE ON listing_version
  FOR EACH ROW EXECUTE FUNCTION protect_listing_version();
--> statement-breakpoint
-- Payment batches lock the parent order in a preceding statement. Test the
-- database clock *after* that wait. Reports already made can always be reviewed.
CREATE FUNCTION guard_listing_payment() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM listing_reservation r JOIN "order" o ON o.id=r.order_id
    WHERE r.order_id=NEW.order_id AND (r.released_at IS NOT NULL OR
      (r.sold_at IS NULL AND o.amount_paid_cents=0 AND r.expires_at<=statement_timestamp()))
  ) THEN
    RAISE EXCEPTION 'Reservation expired' USING ERRCODE='PLS01';
  END IF;
  RETURN NEW;
END; $$;
--> statement-breakpoint
CREATE TRIGGER listing_payment_window BEFORE INSERT ON payment_record
  FOR EACH ROW EXECUTE FUNCTION guard_listing_payment();
--> statement-breakpoint
-- Both cancellation and the expiry worker use the same order lock as payment.
-- Never strand a report on an unreviewable order. A sale is irreversible:
-- a later cancellation or ledger correction cannot relist a transferred design.
CREATE FUNCTION settle_listing() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM listing_reservation WHERE order_id=OLD.id) THEN RETURN NEW; END IF;
  IF (NEW.currency, NEW.total_cents, NEW.deposit_cents, NEW.tos_snapshot, NEW.client_user_id, NEW.creator_page_id)
    IS DISTINCT FROM (OLD.currency, OLD.total_cents, OLD.deposit_cents, OLD.tos_snapshot, OLD.client_user_id, OLD.creator_page_id)
  THEN RAISE EXCEPTION 'Listing contract cannot be changed'; END IF;
  IF NEW.status IN ('cancelled','expired') AND OLD.status<>NEW.status THEN
    IF EXISTS (SELECT 1 FROM payment_record WHERE order_id=OLD.id AND verified_at IS NULL
         AND rejected_at IS NULL AND voided_at IS NULL) THEN RETURN NULL; END IF;
    IF NEW.status='expired' AND (NEW.amount_paid_cents>0 OR EXISTS (
      SELECT 1 FROM listing_reservation WHERE order_id=OLD.id AND (sold_at IS NOT NULL OR expires_at>statement_timestamp())
    )) THEN RETURN NULL; END IF;
    IF NEW.amount_paid_cents=0 THEN
      UPDATE listing_reservation SET released_at=statement_timestamp()
        WHERE order_id=OLD.id AND released_at IS NULL AND sold_at IS NULL;
    END IF;
  END IF;
  IF NEW.amount_paid_cents>=NEW.total_cents OR (NEW.status='cancelled' AND NEW.amount_paid_cents>0) THEN
    UPDATE listing_reservation SET sold_at=statement_timestamp()
      WHERE order_id=OLD.id AND released_at IS NULL AND sold_at IS NULL;
  END IF;
  RETURN NEW;
END; $$;
--> statement-breakpoint
CREATE TRIGGER listing_settlement BEFORE UPDATE OF status, amount_paid_cents, currency, total_cents,
  deposit_cents, tos_snapshot, client_user_id, creator_page_id ON "order"
  FOR EACH ROW EXECUTE FUNCTION settle_listing();
