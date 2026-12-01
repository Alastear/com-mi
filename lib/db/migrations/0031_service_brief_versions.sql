CREATE TABLE "brief_form" (
	"service_id" text PRIMARY KEY NOT NULL,
	"draft" jsonb NOT NULL,
	"revision" integer NOT NULL,
	"published_version_id" text
);
--> statement-breakpoint
CREATE TABLE "brief_form_version" (
	"id" text PRIMARY KEY NOT NULL,
	"service_id" text NOT NULL,
	"definition" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "brief_version_service_key" UNIQUE("service_id","id")
);
--> statement-breakpoint
CREATE TABLE "order_brief_snapshot" (
	"order_id" text PRIMARY KEY NOT NULL,
	"version_id" text NOT NULL,
	"fields" jsonb NOT NULL
);
--> statement-breakpoint
ALTER TABLE "brief_form" ADD CONSTRAINT "brief_form_service_id_service_id_fk" FOREIGN KEY ("service_id") REFERENCES "public"."service"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "brief_form" ADD CONSTRAINT "brief_published_same_service" FOREIGN KEY ("service_id","published_version_id") REFERENCES "public"."brief_form_version"("service_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "brief_form_version" ADD CONSTRAINT "brief_form_version_service_id_service_id_fk" FOREIGN KEY ("service_id") REFERENCES "public"."service"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_brief_snapshot" ADD CONSTRAINT "order_brief_snapshot_order_id_order_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."order"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
-- Older answers already hold the exact buyer-facing labels, order and values. Preserve those
-- labels (including their original language); never reconstruct them from today's service.
INSERT INTO order_brief_snapshot (order_id, version_id, fields)
SELECT order_id, 'legacy-v1', jsonb_agg(jsonb_build_object(
  'id', field_key, 'label', field_label, 'kind', CASE WHEN field_key = 'detail' THEN 'long' ELSE 'short' END,
  'required', field_key = 'detail', 'help', '', 'options', '[]'::jsonb
) ORDER BY sort_order, id)
FROM order_answer GROUP BY order_id;
--> statement-breakpoint
CREATE FUNCTION reject_brief_version_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Published brief versions are immutable';
END;
$$;
--> statement-breakpoint
CREATE TRIGGER brief_version_immutable BEFORE UPDATE ON brief_form_version
FOR EACH ROW EXECUTE FUNCTION reject_brief_version_update();
