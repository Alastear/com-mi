import { sql } from "drizzle-orm";
import { check, index, integer, pgTable, text, timestamp, unique, uniqueIndex } from "drizzle-orm/pg-core";
import { user } from "./auth";
import { creatorPage, service } from "./app";
import { order } from "./order";

const time = (name: string) => timestamp(name, { withTimezone: true });
const shop = () => text("creator_page_id").notNull().references(() => creatorPage.id, { onDelete: "cascade" });
const menu = () => text("service_id").notNull().references(() => service.id, { onDelete: "cascade" });
const client = () => text("client_user_id").notNull().references(() => user.id, { onDelete: "cascade" });

// One opt-in per service. Leaving and rejoining always creates a fresh identity at the back.
export const waitlistEntry = pgTable("waitlist_entry", {
  id: text("id").primaryKey(),
  creatorPageId: shop(),
  serviceId: menu(),
  clientUserId: client(),
  mode: text("mode").notNull(),
  consentVersion: integer("consent_version").notNull(),
  joinedAt: time("joined_at").notNull().defaultNow(),
  endedAt: time("ended_at"),
  emailHash: text("email_hash"),
  emailConfirmedAt: time("email_confirmed_at"),
}, t => [
  uniqueIndex("waitlist_active_once").on(t.serviceId, t.clientUserId).where(sql`${t.endedAt} is null`),
  index("waitlist_fifo_idx").on(t.serviceId, t.joinedAt, t.id).where(sql`${t.endedAt} is null`),
  index("waitlist_client_idx").on(t.clientUserId, t.joinedAt).where(sql`${t.endedAt} is null`),
  check("waitlist_mode", sql`${t.mode} in ('sandbox','resend')`),
]);

export const waitlistOpening = pgTable("waitlist_opening", {
  id: text("id").primaryKey(),
  creatorPageId: shop(),
  serviceId: menu(),
  ownerUserId: text("owner_user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
  audienceHash: text("audience_hash").notNull(),
  capacity: integer("capacity").notNull(),
  ttlHours: integer("ttl_hours").notNull(),
  openedAt: time("opened_at").notNull().defaultNow(),
  closedAt: time("closed_at"),
}, t => [
  uniqueIndex("waitlist_one_round").on(t.serviceId).where(sql`${t.closedAt} is null`),
  index("waitlist_round_idx").on(t.creatorPageId, t.serviceId, t.openedAt),
  check("waitlist_round_limits", sql`${t.capacity} between 1 and 20 and ${t.ttlHours} in (24,48,72)`),
]);

// The invitation IS the time-limited reservation. A claimed slot stays consumed in
// this round even if its order is cancelled; only unclaimed holds can be recycled.
export const waitlistInvitation = pgTable("waitlist_invitation", {
  id: text("id").primaryKey(),
  openingId: text("opening_id").notNull().references(() => waitlistOpening.id, { onDelete: "cascade" }),
  entryId: text("entry_id").notNull().unique().references(() => waitlistEntry.id, { onDelete: "cascade" }),
  clientUserId: client(),
  slot: integer("slot").notNull(),
  issuedAt: time("issued_at").notNull().defaultNow(),
  expiresAt: time("expires_at").notNull(),
  releasedAt: time("released_at"),
  claimedAt: time("claimed_at"),
  orderId: text("order_id").unique().references(() => order.id, { onDelete: "set null" }),
}, t => [
  unique("waitlist_one_invite").on(t.openingId, t.clientUserId),
  uniqueIndex("waitlist_one_slot").on(t.openingId, t.slot).where(sql`${t.releasedAt} is null`),
  index("waitlist_due_idx").on(t.expiresAt, t.openingId).where(sql`${t.releasedAt} is null and ${t.claimedAt} is null`),
  check("waitlist_slot", sql`${t.slot} between 1 and 20`),
  check("waitlist_claim", sql`(${t.claimedAt} is null or (${t.releasedAt} is null and ${t.claimedAt} < ${t.expiresAt}))
    and (${t.orderId} is null or ${t.claimedAt} is not null)`),
]);
