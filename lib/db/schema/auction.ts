import { sql } from "drizzle-orm";
import { check, foreignKey, index, integer, jsonb, pgTable, text, timestamp, unique, uniqueIndex, type AnyPgColumn } from "drizzle-orm/pg-core";
import { user } from "./auth";
import { listingVersion } from "./listing";
import { order } from "./order";

const time = (name: string) => timestamp(name, { withTimezone: true });

// A round owns one immutable, single-slot listing revision. A second chance is
// a NEW, private round bound to one losing bid, never a replacement winner.
export const auction = pgTable("auction", {
  id: text("id").primaryKey(),
  listingId: text("listing_id").notNull(),
  revision: integer("revision").notNull(),
  ownerUserId: text("owner_user_id").notNull().references(() => user.id),
  terms: jsonb("terms").$type<string[]>().notNull(),
  policy: integer("policy").notNull().default(1),
  stepCents: integer("step_cents").notNull(),
  offeredBidId: text("offered_bid_id").unique().references((): AnyPgColumn => bid.id),
  openedAt: time("opened_at").notNull(),
  originalEndsAt: time("original_ends_at").notNull(),
  endsAt: time("ends_at").notNull(),
  version: integer("version").notNull().default(0),
}, t => [
  foreignKey({ name: "auction_contract", columns: [t.listingId, t.revision],
    foreignColumns: [listingVersion.listingId, listingVersion.revision] }),
  unique("auction_round").on(t.listingId, t.revision),
  index("auction_due").on(t.endsAt, t.id),
  check("auction_rules", sql`${t.policy}=1 and ${t.stepCents} between 100 and 100000000 and ${t.stepCents}%100=0
    and ${t.version} between 0 and 1000000 and ${t.originalEndsAt}>${t.openedAt}
    and ${t.endsAt} between ${t.originalEndsAt} and ${t.originalEndsAt}+interval '30 minutes'`),
]);

// The append-only ledger records rejected attempts too. Only accepted rows
// advance the round's version, which is also the public bid count.
export const bid = pgTable("bid", {
  id: text("id").primaryKey(),
  auctionId: text("auction_id").notNull().references(() => auction.id),
  clientUserId: text("client_user_id").notNull().references(() => user.id),
  requestId: text("request_id").notNull(),
  amountCents: integer("amount_cents").notNull(),
  version: integer("version").notNull(),
  result: text("result").notNull(),
  placedAt: time("placed_at").notNull(),
  endsAt: time("ends_at").notNull(),
}, t => [
  unique("bid_retry").on(t.clientUserId, t.requestId),
  uniqueIndex("bid_position").on(t.auctionId, t.version).where(sql`${t.result}='accepted'`),
  index("bid_participant").on(t.clientUserId, t.auctionId, t.version).where(sql`${t.result}='accepted'`),
  check("bid_amount", sql`${t.amountCents} between 100 and 100000000 and ${t.amountCents}%100=0`),
  check("bid_result", sql`${t.result} in ('accepted','closed','low','changed','leading','unavailable','rate')`),
]);

export const auctionResolution = pgTable("auction_resolution", {
  auctionId: text("auction_id").primaryKey().references(() => auction.id),
  outcome: text("outcome").notNull(),
  bidId: text("bid_id").unique().references(() => bid.id),
  orderId: text("order_id").unique().references(() => order.id),
  closedAt: time("closed_at").notNull(),
}, t => [
  check("auction_result", sql`(${t.outcome}='won' and ${t.bidId} is not null and ${t.orderId} is not null)
    or (${t.outcome} in ('empty','cancelled','blocked','lapsed') and ${t.bidId} is null and ${t.orderId} is null)`),
]);

export const auctionReport = pgTable("auction_report", {
  id: text("id").primaryKey(),
  auctionId: text("auction_id").notNull().references(() => auction.id),
  userId: text("user_id").notNull().references(() => user.id),
  reason: text("reason").notNull(),
  createdAt: time("created_at").notNull().defaultNow(),
}, t => [unique("auction_report_once").on(t.auctionId, t.userId)]);
