CREATE TABLE "milestone_agreement_version" (
	"id" text PRIMARY KEY NOT NULL,
	"order_id" text NOT NULL,
	"quote_id" text NOT NULL,
	"revision" integer NOT NULL,
	"base_id" text,
	"stages" jsonb NOT NULL,
	"total_cents" integer NOT NULL,
	"deposit_cents" integer NOT NULL,
	"currency" text NOT NULL,
	"proposed_by" text NOT NULL,
	"proposed_at" timestamp with time zone DEFAULT statement_timestamp() NOT NULL,
	"decision" text,
	"decided_by" text,
	"decided_at" timestamp with time zone,
	CONSTRAINT "milestone_terms" CHECK ("milestone_agreement_version"."total_cents" between 200 and 50000000 and "milestone_agreement_version"."deposit_cents" between 0 and "milestone_agreement_version"."total_cents"
    and jsonb_array_length("milestone_agreement_version"."stages") between 2 and 8 and "milestone_agreement_version"."revision">=1 and ("milestone_agreement_version"."revision"=1)=("milestone_agreement_version"."base_id" is null)),
	CONSTRAINT "milestone_decision" CHECK (("milestone_agreement_version"."decision" is null and "milestone_agreement_version"."decided_by" is null and "milestone_agreement_version"."decided_at" is null)
    or ("milestone_agreement_version"."decision" is not null and "milestone_agreement_version"."decision" in ('accepted','declined','withdrawn') and "milestone_agreement_version"."decided_by" is not null and "milestone_agreement_version"."decided_at" is not null))
);
--> statement-breakpoint
CREATE TABLE "milestone_delivery" (
	"delivery_id" text PRIMARY KEY NOT NULL,
	"order_id" text NOT NULL,
	"position" integer NOT NULL,
	"agreement_id" text NOT NULL,
	"released_by" text NOT NULL,
	"released_at" timestamp with time zone DEFAULT statement_timestamp() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "milestone_refund" (
	"id" text PRIMARY KEY NOT NULL,
	"order_id" text NOT NULL,
	"amount_cents" integer NOT NULL,
	"reason" text NOT NULL,
	"recorded_by" text NOT NULL,
	"recorded_at" timestamp with time zone DEFAULT statement_timestamp() NOT NULL,
	CONSTRAINT "refund_positive" CHECK ("milestone_refund"."amount_cents">0 and "milestone_refund"."amount_cents"%100=0 and length(trim("milestone_refund"."reason")) between 1 and 300)
);
--> statement-breakpoint
CREATE TABLE "order_milestone" (
	"order_id" text NOT NULL,
	"position" integer NOT NULL,
	"phase" text DEFAULT 'waiting' NOT NULL,
	"used" integer DEFAULT 0 NOT NULL,
	"version" integer DEFAULT 0 NOT NULL,
	"started_at" timestamp with time zone,
	"preview" text,
	"delivery_id" text,
	"files" jsonb,
	"approved_at" timestamp with time zone,
	CONSTRAINT "order_milestone_order_id_position_pk" PRIMARY KEY("order_id","position"),
	CONSTRAINT "milestone_phase" CHECK ("order_milestone"."position" between 1 and 8 and "order_milestone"."used" between 0 and 20
    and "order_milestone"."phase" in ('waiting','working','review','approved','released')
    and ("order_milestone"."phase" in ('approved','released'))=("order_milestone"."approved_at" is not null)
    and ("order_milestone"."phase" in ('review','approved','released'))=("order_milestone"."preview" is not null and "order_milestone"."delivery_id" is not null and "order_milestone"."files" is not null))
);
--> statement-breakpoint
CREATE TABLE "payment_allocation" (
	"payment_id" text NOT NULL,
	"order_id" text NOT NULL,
	"position" integer NOT NULL,
	"agreement_id" text NOT NULL,
	"amount_cents" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT statement_timestamp() NOT NULL,
	CONSTRAINT "payment_allocation_payment_id_position_pk" PRIMARY KEY("payment_id","position"),
	CONSTRAINT "allocation_positive" CHECK ("payment_allocation"."amount_cents">0 and "payment_allocation"."amount_cents"%100=0)
);
--> statement-breakpoint
ALTER TABLE "milestone_agreement_version" ADD CONSTRAINT "milestone_agreement_version_order_id_order_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."order"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "milestone_agreement_version" ADD CONSTRAINT "milestone_agreement_version_quote_id_order_quote_id_fk" FOREIGN KEY ("quote_id") REFERENCES "public"."order_quote"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "milestone_delivery" ADD CONSTRAINT "milestone_delivery_delivery_id_delivery_id_fk" FOREIGN KEY ("delivery_id") REFERENCES "public"."delivery"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "milestone_delivery" ADD CONSTRAINT "milestone_delivery_order_id_order_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."order"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "milestone_delivery" ADD CONSTRAINT "release_agreement_fk" FOREIGN KEY ("agreement_id") REFERENCES "public"."milestone_agreement_version"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "milestone_delivery" ADD CONSTRAINT "release_stage_fk" FOREIGN KEY ("order_id","position") REFERENCES "public"."order_milestone"("order_id","position") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "milestone_refund" ADD CONSTRAINT "milestone_refund_order_id_order_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."order"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_milestone" ADD CONSTRAINT "order_milestone_order_id_order_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."order"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_allocation" ADD CONSTRAINT "payment_allocation_payment_id_payment_record_id_fk" FOREIGN KEY ("payment_id") REFERENCES "public"."payment_record"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_allocation" ADD CONSTRAINT "payment_allocation_order_id_order_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."order"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_allocation" ADD CONSTRAINT "allocation_agreement_fk" FOREIGN KEY ("agreement_id") REFERENCES "public"."milestone_agreement_version"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_allocation" ADD CONSTRAINT "allocation_stage_fk" FOREIGN KEY ("order_id","position") REFERENCES "public"."order_milestone"("order_id","position") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "milestone_revision" ON "milestone_agreement_version" USING btree ("quote_id","revision");--> statement-breakpoint
CREATE UNIQUE INDEX "milestone_proposal" ON "milestone_agreement_version" USING btree ("order_id") WHERE "milestone_agreement_version"."base_id" is not null and "milestone_agreement_version"."decision" is null;--> statement-breakpoint
CREATE INDEX "milestone_versions" ON "milestone_agreement_version" USING btree ("order_id","revision");--> statement-breakpoint
CREATE UNIQUE INDEX "milestone_release" ON "milestone_delivery" USING btree ("order_id","position");--> statement-breakpoint
CREATE INDEX "milestone_refund_order" ON "milestone_refund" USING btree ("order_id");--> statement-breakpoint
CREATE INDEX "allocation_stage" ON "payment_allocation" USING btree ("order_id","position");
--> statement-breakpoint
-- All writers first lock the order in a separate statement. The active version
-- is the last consent, never the newest proposal. A void does not reassign cash.
CREATE VIEW milestone_balance AS
SELECT m.*, a.id AS agreement_id, a.revision, a.stages->(m.position-1) AS terms,
  (a.stages->(m.position-1)->>'amountCents')::int AS amount,
  m.position=jsonb_array_length(a.stages) AS last_stage,
  receipts.paid, receipts.allocated
FROM order_milestone m
JOIN LATERAL (
  SELECT v.* FROM milestone_agreement_version v WHERE v.order_id=m.order_id
    AND v.decision='accepted' ORDER BY v.revision DESC LIMIT 1
) a ON true
JOIN LATERAL (
  SELECT count(*)>0 AS allocated, coalesce(sum(x.amount_cents) FILTER (
    WHERE p.verified_at IS NOT NULL AND p.voided_at IS NULL AND p.rejected_at IS NULL),0)::int AS paid
  FROM payment_allocation x JOIN payment_record p ON p.id=x.payment_id AND p.order_id=x.order_id
  WHERE x.order_id=m.order_id AND x.position=m.position
) receipts ON true;
--> statement-breakpoint
CREATE FUNCTION protect_milestone_history() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Milestone history is append-only';
END; $$;
--> statement-breakpoint
CREATE TRIGGER allocation_immutable BEFORE UPDATE OR DELETE ON payment_allocation
  FOR EACH ROW EXECUTE FUNCTION protect_milestone_history();
--> statement-breakpoint
CREATE TRIGGER milestone_delivery_immutable BEFORE UPDATE OR DELETE ON milestone_delivery
  FOR EACH ROW EXECUTE FUNCTION protect_milestone_history();
--> statement-breakpoint
CREATE TRIGGER milestone_refund_immutable BEFORE UPDATE OR DELETE ON milestone_refund
  FOR EACH ROW EXECUTE FUNCTION protect_milestone_history();
--> statement-breakpoint
CREATE FUNCTION protect_agreement() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP='DELETE' OR OLD.decision IS NOT NULL OR NEW.decision IS NULL OR
    (to_jsonb(NEW)-ARRAY['decision','decided_at','decided_by']) IS DISTINCT FROM
    (to_jsonb(OLD)-ARRAY['decision','decided_at','decided_by']) THEN
    RAISE EXCEPTION 'Only a single decision is allowed';
  END IF;
  IF NEW.decision='accepted' AND NOT EXISTS (
    SELECT 1 FROM "order" o JOIN creator_page p ON p.id=o.creator_page_id
    WHERE o.id=NEW.order_id AND o.client_user_id=NEW.decided_by AND p.user_id=NEW.proposed_by
      AND p.user_id<>o.client_user_id AND o.currency=NEW.currency
  ) THEN RAISE EXCEPTION 'Invalid consent'; END IF;
  RETURN NEW;
END; $$;
--> statement-breakpoint
CREATE TRIGGER agreement_immutable BEFORE UPDATE OR DELETE ON milestone_agreement_version
  FOR EACH ROW EXECUTE FUNCTION protect_agreement();
--> statement-breakpoint
-- Apply prices and the clock only upon explicit consent. Revisions keep both
-- the original quote and every prior signed schedule intact.
CREATE FUNCTION apply_agreement() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE duration interval; quota int;
BEGIN
  IF NEW.total_cents<>(SELECT sum((s->>'amountCents')::int) FROM jsonb_array_elements(NEW.stages) s)
    OR EXISTS (SELECT 1 FROM jsonb_array_elements(NEW.stages) WITH ORDINALITY t(s,n)
      WHERE (s->>'amountCents')::int<=0 OR (s->>'amountCents')::int%100<>0
        OR (s->>'day')::int NOT BETWEEN 1 AND 365
        OR (s->>'day')::int<=(NEW.stages->(n::int-2)->>'day')::int AND n>1)
    THEN RAISE EXCEPTION 'Invalid milestone schedule'; END IF;
  duration := (NEW.stages->-1->>'day')::int * interval '24 hours';
  SELECT sum((s->>'revisions')::int) INTO quota FROM jsonb_array_elements(NEW.stages) s;
  IF NEW.base_id IS NULL THEN
    UPDATE order_quote SET accepted_at=NEW.decided_at WHERE id=NEW.quote_id AND order_id=NEW.order_id
      AND accepted_at IS NULL AND superseded_at IS NULL AND total_cents=NEW.total_cents
      AND deposit_cents=NEW.deposit_cents AND (expires_at IS NULL OR expires_at>statement_timestamp());
    IF NOT FOUND THEN RAISE EXCEPTION 'Stale quote'; END IF;
    INSERT INTO order_milestone(order_id,position)
      SELECT NEW.order_id,generate_series(1,jsonb_array_length(NEW.stages));
  END IF;
  UPDATE "order" SET
    status=CASE WHEN NEW.base_id IS NULL THEN 'accepted' ELSE status END,
    subtotal_cents=NEW.total_cents, addons_cents=0, discount_cents=0, total_cents=NEW.total_cents,
    deposit_cents=NEW.deposit_cents, revisions_allowed=quota, updated_at=statement_timestamp(),
    deposit_met_at=coalesce(deposit_met_at,CASE WHEN NEW.deposit_cents=0 THEN NEW.decided_at END),
    due_at=coalesce(deposit_met_at,CASE WHEN NEW.deposit_cents=0 THEN NEW.decided_at ELSE created_at END)+duration
  WHERE id=NEW.order_id AND ((NEW.base_id IS NULL AND status='quoted') OR
    (NEW.base_id IS NOT NULL AND status IN ('accepted','in_progress') AND deposit_cents=NEW.deposit_cents))
    AND amount_paid_cents<=NEW.total_cents;
  IF NOT FOUND THEN RAISE EXCEPTION 'Stale order'; END IF;
  DELETE FROM order_item WHERE order_id=NEW.order_id;
  INSERT INTO order_item(id,order_id,label,kind,unit_price_cents,quantity,source_id,sort_order)
    SELECT 'oitm_'||replace(gen_random_uuid()::text,'-',''),NEW.order_id,s->>'label','custom',
      (s->>'amountCents')::int,1,NEW.id,n-1 FROM jsonb_array_elements(NEW.stages) WITH ORDINALITY t(s,n);
  RETURN NULL;
END; $$;
--> statement-breakpoint
CREATE TRIGGER agreement_apply AFTER UPDATE ON milestone_agreement_version FOR EACH ROW
  WHEN (NEW.decision='accepted') EXECUTE FUNCTION apply_agreement();
--> statement-breakpoint
-- Fill the oldest actual gap once, on the existing payment writer's transition
-- into verified. No rebalancing when another payment is subsequently voided.
CREATE FUNCTION allocate_milestone_payment() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE remaining int := NEW.amount_cents; share int; b record;
BEGIN
  IF NOT EXISTS (SELECT FROM order_milestone WHERE order_id=NEW.order_id) THEN RETURN NULL; END IF;
  IF TG_OP='UPDATE' AND OLD.verified_at IS NOT NULL THEN
    IF NEW.verified_at IS DISTINCT FROM OLD.verified_at OR NEW.amount_cents<>OLD.amount_cents
      OR NEW.rejected_at IS NOT NULL OR OLD.voided_at IS NOT NULL OR NEW.order_id<>OLD.order_id
      THEN RAISE EXCEPTION 'Invalid payment correction'; END IF;
    RETURN NULL;
  END IF;
  IF NEW.verified_at IS NULL OR NEW.rejected_at IS NOT NULL OR NEW.voided_at IS NOT NULL THEN RETURN NULL; END IF;
  IF remaining<=0 THEN RAISE EXCEPTION 'Invalid payment'; END IF;
  FOR b IN SELECT * FROM milestone_balance WHERE order_id=NEW.order_id ORDER BY position LOOP
    share := least(remaining,b.amount-b.paid);
    IF share>0 THEN
      INSERT INTO payment_allocation(payment_id,order_id,position,agreement_id,amount_cents)
        VALUES (NEW.id,NEW.order_id,b.position,b.agreement_id,share);
      remaining := remaining-share;
    END IF;
    EXIT WHEN remaining=0;
  END LOOP;
  IF remaining<>0 THEN RAISE EXCEPTION 'Payment exceeds milestone balance'; END IF;
  RETURN NULL;
END; $$;
--> statement-breakpoint
CREATE TRIGGER milestone_allocate AFTER INSERT OR UPDATE ON payment_record
  FOR EACH ROW EXECUTE FUNCTION allocate_milestone_payment();
--> statement-breakpoint
-- Existing workflows may still try to mutate the order (old tab, board,
-- lifecycle). Only the final paid release can start the completion clock.
CREATE FUNCTION guard_milestone_order() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT FROM order_milestone WHERE order_id=OLD.id) THEN RETURN NEW; END IF;
  IF NEW.status<>OLD.status AND NEW.status IN ('delivered','completed','cancelled') AND EXISTS (
    SELECT FROM payment_record WHERE order_id=OLD.id AND verified_at IS NULL AND rejected_at IS NULL
      AND voided_at IS NULL) THEN RETURN NULL; END IF;
  IF NEW.status<>OLD.status AND NEW.status IN ('delivered','completed') AND
    (NEW.amount_paid_cents<>NEW.total_cents OR EXISTS (SELECT FROM milestone_balance
      WHERE order_id=OLD.id AND (phase<>'released' OR amount<>paid))) THEN RETURN NULL; END IF;
  IF NEW.status IN ('in_review','revision_requested') OR
    (NEW.status='in_progress' AND NOT EXISTS (SELECT FROM order_milestone WHERE order_id=OLD.id AND phase<>'waiting'))
    THEN RETURN NULL; END IF;
  RETURN NEW;
END; $$;
--> statement-breakpoint
CREATE TRIGGER milestone_order_guard BEFORE UPDATE OF status ON "order"
  FOR EACH ROW EXECUTE FUNCTION guard_milestone_order();
--> statement-breakpoint
CREATE FUNCTION guard_milestone_delivery() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT FROM order_milestone WHERE order_id=OLD.order_id) THEN RETURN NEW; END IF;
  IF NOT EXISTS (SELECT FROM milestone_balance b JOIN "order" o ON o.id=b.order_id
    WHERE b.order_id=OLD.order_id AND b.delivery_id=OLD.id AND b.phase='released' AND b.paid=b.amount
      AND b.files=NEW.media_ids AND (NOT b.last_stage OR o.amount_paid_cents=o.total_cents))
    THEN RAISE EXCEPTION 'Missing paid milestone approval'; END IF;
  RETURN NEW;
END; $$;
--> statement-breakpoint
CREATE TRIGGER milestone_delivery_guard BEFORE UPDATE OF released_at ON delivery
  FOR EACH ROW WHEN (OLD.released_at IS NULL AND NEW.released_at IS NOT NULL)
  EXECUTE FUNCTION guard_milestone_delivery();
--> statement-breakpoint
-- The winning compare-and-set is the only writer of parent progress. Fail the
-- entire transaction if either half of the hand-off cannot be persisted.
CREATE FUNCTION advance_milestone() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE b record;
BEGIN
  SELECT * INTO STRICT b FROM milestone_balance WHERE order_id=NEW.order_id AND position=NEW.position;
  IF OLD.phase='released' OR NEW.version<>OLD.version+1 THEN RAISE EXCEPTION 'Stale milestone'; END IF;
  IF NEW.phase='released' THEN
    IF OLD.phase<>'approved' OR b.paid<>b.amount THEN RAISE EXCEPTION 'Not approved and funded'; END IF;
    UPDATE delivery SET released_at=statement_timestamp() WHERE order_id=NEW.order_id AND id=NEW.delivery_id
      AND media_ids=NEW.files AND released_at IS NULL;
    IF NOT FOUND THEN RAISE EXCEPTION 'Stale delivery'; END IF;
    INSERT INTO milestone_delivery(delivery_id,order_id,position,agreement_id,released_by)
      SELECT NEW.delivery_id,o.id,NEW.position,b.agreement_id,p.user_id FROM "order" o
      JOIN creator_page p ON p.id=o.creator_page_id WHERE o.id=NEW.order_id;
  END IF;
  UPDATE "order" SET status=CASE WHEN b.last_stage AND NEW.phase='released' THEN 'delivered' ELSE 'in_progress' END,
    updated_at=statement_timestamp(),revisions_used=revisions_used+NEW.used-OLD.used,
    approved_preview_id=CASE WHEN b.last_stage AND NEW.phase IN ('approved','released') THEN NEW.preview END
    WHERE id=NEW.order_id AND status IN ('accepted','in_progress');
  IF NOT FOUND THEN RAISE EXCEPTION 'Order not active'; END IF;
  RETURN NULL;
END; $$;
--> statement-breakpoint
CREATE TRIGGER milestone_advance AFTER UPDATE ON order_milestone
  FOR EACH ROW EXECUTE FUNCTION advance_milestone();
