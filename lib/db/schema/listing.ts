import { sql } from "drizzle-orm";
import { check, foreignKey, index, integer, pgTable, text, timestamp, unique, uniqueIndex } from "drizzle-orm/pg-core";
import { creatorPage } from "./app";
import { user } from "./auth";
import { order } from "./order";

const time = (name: string) => timestamp(name, { withTimezone: true });

// Inventory belongs to the listing, never to an editable version. Sold is derived
// from permanent sales, so publishing a new price cannot recreate inventory.
export const listing = pgTable("listing", {
  id: text("id").primaryKey(),
  creatorPageId: text("creator_page_id").notNull().references(() => creatorPage.id, { onDelete: "cascade" }),
  kind: text("kind").notNull(),
  slots: integer("slots").notNull(),
  status: text("status").notNull(),
  revision: integer("revision").notNull().default(1),
  createdAt: time("created_at").notNull().defaultNow(),
  updatedAt: time("updated_at").notNull().defaultNow(),
}, t => [
  index("listing_shop_idx").on(t.creatorPageId, t.status, t.createdAt),
  check("listing_stock", sql`(${t.kind}='adopt' and ${t.slots}=1) or (${t.kind}='ych' and ${t.slots} between 1 and 20)`),
  check("listing_status", sql`${t.status} in ('draft','published','paused','archived','auction')`),
]);

export const listingVersion = pgTable("listing_version", {
  listingId: text("listing_id").notNull().references(() => listing.id, { onDelete: "cascade" }),
  revision: integer("revision").notNull(),
  title: text("title").notNull(),
  description: text("description").notNull(),
  rights: text("rights").notNull(),
  // A historical identifier: only current covers and contracts retain their file.
  coverMediaId: text("cover_media_id").notNull(),
  currency: text("currency").notNull(),
  priceCents: integer("price_cents").notNull(),
  deliveryDays: integer("delivery_days").notNull(),
  createdAt: time("created_at").notNull().defaultNow(),
}, t => [
  unique("listing_revision").on(t.listingId, t.revision),
  index("listing_cover_idx").on(t.coverMediaId),
  check("listing_quote", sql`${t.priceCents} between 100 and 100000000 and ${t.priceCents}%100=0 and ${t.deliveryDays} between 1 and 365`),
]);

// A hold and its accepted, unpaid order are created in the same transaction.
export const listingReservation = pgTable("listing_reservation", {
  orderId: text("order_id").primaryKey().references(() => order.id),
  listingId: text("listing_id").notNull(),
  revision: integer("revision").notNull(),
  clientUserId: text("client_user_id").notNull().references(() => user.id),
  requestId: text("request_id").notNull(),
  slot: integer("slot").notNull(),
  reservedAt: time("reserved_at").notNull(),
  expiresAt: time("expires_at").notNull(),
  releasedAt: time("released_at"),
  soldAt: time("sold_at"),
}, t => [
  foreignKey({ name: "listing_contract", columns: [t.listingId, t.revision],
    foreignColumns: [listingVersion.listingId, listingVersion.revision] }),
  unique("listing_retry").on(t.clientUserId, t.requestId),
  uniqueIndex("listing_live_slot").on(t.listingId, t.slot).where(sql`${t.releasedAt} is null`),
  uniqueIndex("listing_live_client").on(t.listingId, t.clientUserId).where(sql`${t.releasedAt} is null`),
  index("listing_expiry_idx").on(t.expiresAt).where(sql`${t.releasedAt} is null and ${t.soldAt} is null`),
  check("listing_hold", sql`${t.slot} between 1 and 20 and ${t.expiresAt}>${t.reservedAt} and (${t.releasedAt} is null or ${t.soldAt} is null)`),
]);
