import { sql } from "drizzle-orm";
import { boolean, check, index, integer, pgTable, primaryKey, text, timestamp, unique, uniqueIndex } from "drizzle-orm/pg-core";
import { user } from "./auth";
import { order } from "./order";
import { waitlistEntry } from "./waitlist";
import { auction } from "./auction";

const time = (name: string) => timestamp(name, { withTimezone: true });

/** Only the event identity is durable. No email body, address, brief or storage link. */
export const domainEvent = pgTable("domain_event", {
  id: text("id").primaryKey(),
  kind: text("kind").notNull(),
  orderId: text("order_id").references(() => order.id, { onDelete: "cascade" }),
  entryId: text("entry_id").references(() => waitlistEntry.id, { onDelete: "cascade" }),
  auctionId: text("auction_id").references(() => auction.id),
  version: integer("version").notNull(),
  createdAt: time("created_at").notNull().defaultNow(),
}, t => [
  unique("event_order_version").on(t.orderId, t.kind, t.version),
  unique("event_entry_version").on(t.entryId, t.kind, t.version),
  unique("event_auction_version").on(t.auctionId, t.kind, t.version),
  check("event_subject", sql`num_nonnulls(${t.orderId},${t.entryId},${t.auctionId})=1 and
    (${t.orderId} is not null or (${t.entryId} is not null and ${t.kind} in ('waitlist_confirm','waitlist_invited'))
      or (${t.auctionId} is not null and ${t.kind} in ('auction_bid','auction_ending','auction_offered','auction_closed')))`),
]);

export const notificationPreference = pgTable("notification_preference", {
  userId: text("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
  kind: text("kind").notNull(),
  inApp: boolean("in_app").notNull().default(true),
  email: boolean("email").notNull().default(true),
  version: integer("version").notNull().default(1),
  // A disable/enable cycle invalidates queued mail, even if no worker ran in between.
  emailVersion: integer("email_version").notNull().default(0),
}, t => [primaryKey({ columns: [t.userId, t.kind] })]);

export const notificationDelivery = pgTable("notification_delivery", {
  id: text("id").primaryKey(),
  eventId: text("event_id").notNull().references(() => domainEvent.id, { onDelete: "cascade" }),
  recipientId: text("recipient_id").notNull().references(() => user.id, { onDelete: "cascade" }),
  channel: text("channel").notNull(),
  mode: text("mode").notNull(),
  status: text("status").notNull(),
  audienceHash: text("audience_hash"),
  locale: text("locale").notNull(),
  attempts: integer("attempts").notNull().default(0),
  requeues: integer("requeues").notNull().default(0),
  nextAttemptAt: time("next_attempt_at").notNull().defaultNow(),
  leaseToken: text("lease_token"),
  leaseUntil: time("lease_until"),
  uncertainSince: time("uncertain_since"),
  lastErrorCode: text("last_error_code"),
  acceptedAt: time("accepted_at"),
  createdAt: time("created_at").notNull().defaultNow(),
}, t => [
  uniqueIndex("delivery_single_once").on(t.eventId, t.recipientId, t.channel).where(sql`${t.channel} <> 'web_push'`),
  uniqueIndex("delivery_push_once").on(t.eventId, t.recipientId, t.audienceHash).where(sql`${t.channel} = 'web_push'`),
  check("delivery_channel", sql`${t.channel} in ('in_app','email','discord') or (${t.channel} = 'web_push' and ${t.audienceHash} is not null)`),
  check("delivery_state", sql`${t.status} in ('pending','sending','sent','retry','dead','suppressed','simulated')`),
  check("delivery_lease", sql`(${t.status} = 'sending' and ${t.leaseToken} is not null and ${t.leaseUntil} is not null)
    or (${t.status} <> 'sending' and ${t.leaseToken} is null and ${t.leaseUntil} is null)`),
  index("delivery_due_idx").on(t.mode, t.nextAttemptAt, t.id).where(sql`${t.status} in ('pending','retry')`),
  index("delivery_lease_idx").on(t.mode, t.leaseUntil).where(sql`${t.status} = 'sending'`),
  index("delivery_dead_idx").on(t.mode, t.id).where(sql`${t.status} = 'dead'`),
]);

export const notificationWorker = pgTable("notification_worker", {
  mode: text("mode").primaryKey(),
  startedAt: time("started_at").notNull(),
  succeededAt: time("succeeded_at"),
  failedAt: time("failed_at"),
});

export const notificationRetryAudit = pgTable("notification_retry_audit", {
  id: text("id").primaryKey(),
  deliveryId: text("delivery_id").notNull(),
  actorUserId: text("actor_user_id").references(() => user.id, { onDelete: "set null" }),
  errorCode: text("error_code").notNull(),
  requeue: integer("requeue").notNull(),
  createdAt: time("created_at").notNull().defaultNow(),
}, t => [unique("delivery_retry_once").on(t.deliveryId, t.requeue)]);
