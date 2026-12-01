CREATE TABLE "shop_credit_preference" (
	"creator_page_id" text PRIMARY KEY NOT NULL,
	"hidden" boolean DEFAULT false NOT NULL
);
--> statement-breakpoint
ALTER TABLE "shop_credit_preference" ADD CONSTRAINT "shop_credit_preference_creator_page_id_creator_page_id_fk" FOREIGN KEY ("creator_page_id") REFERENCES "public"."creator_page"("id") ON DELETE cascade ON UPDATE no action;