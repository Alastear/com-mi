CREATE TABLE "order_reference" (
	"id" text PRIMARY KEY NOT NULL,
	"buyer_id" text,
	"service_id" text,
	"order_id" text,
	"request_id" text NOT NULL,
	"digest" text NOT NULL,
	"filename" text NOT NULL,
	"bytes" integer NOT NULL,
	"position" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_write_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ready_at" timestamp with time zone,
	"claimed_at" timestamp with time zone,
	"expires_at" timestamp with time zone DEFAULT now() + interval '24 hours',
	"retired_at" timestamp with time zone,
	CONSTRAINT "reference_retry_key" UNIQUE("buyer_id","service_id","request_id"),
	CONSTRAINT "reference_order_slot" UNIQUE("order_id","position"),
	CONSTRAINT "reference_bytes" CHECK ("order_reference"."bytes" between 1 and 3145728),
	CONSTRAINT "reference_state" CHECK (("order_reference"."claimed_at" is null and "order_reference"."order_id" is null and "order_reference"."position" is null and "order_reference"."expires_at" is not null)
    or ("order_reference"."claimed_at" is not null and "order_reference"."ready_at" is not null and "order_reference"."position" is not null and "order_reference"."position" between 1 and 5))
);
--> statement-breakpoint
ALTER TABLE "order_reference" ADD CONSTRAINT "order_reference_buyer_id_user_id_fk" FOREIGN KEY ("buyer_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_reference" ADD CONSTRAINT "order_reference_service_id_service_id_fk" FOREIGN KEY ("service_id") REFERENCES "public"."service"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_reference" ADD CONSTRAINT "order_reference_order_id_order_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."order"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "reference_expiry_idx" ON "order_reference" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "reference_retired_idx" ON "order_reference" USING btree ("retired_at") WHERE "order_reference"."retired_at" is not null;
--> statement-breakpoint
-- A partial claim must abort the Neon batch (including the order, answers and timeline).
CREATE FUNCTION require_reference_count(actual integer, expected integer) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF actual <> expected OR expected NOT BETWEEN 1 AND 5 THEN
    RAISE EXCEPTION 'Reference selection changed' USING ERRCODE = 'PBR01';
  END IF;
END; $$;
--> statement-breakpoint
-- Start the clock on the transition itself, including automatic expiry/completion.
-- Later notes, messages or edits must not extend retention.
CREATE FUNCTION close_reference_retention() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE order_reference SET expires_at = statement_timestamp() + interval '30 days'
  WHERE order_id = NEW.id AND expires_at IS NULL;
  RETURN NULL;
END; $$;
--> statement-breakpoint
CREATE TRIGGER reference_terminal_retention AFTER UPDATE OF status ON "order"
FOR EACH ROW WHEN (NEW.status IN ('completed','declined','cancelled','expired')
  AND OLD.status NOT IN ('completed','declined','cancelled','expired'))
EXECUTE FUNCTION close_reference_retention();
