import { boolean, pgTable, text } from "drizzle-orm/pg-core";
import { creatorPage } from "./app";

/** Optional owner preference. No row means the storefront shows its credit. */
export const shopCreditPreference = pgTable("shop_credit_preference", {
  creatorPageId: text("creator_page_id").primaryKey().references(() => creatorPage.id, { onDelete: "cascade" }),
  hidden: boolean("hidden").notNull().default(false),
});
