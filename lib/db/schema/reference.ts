import { sql } from "drizzle-orm";
import { check, index, integer, pgTable, text, timestamp, unique } from "drizzle-orm/pg-core";
import { user } from "./auth";
import { service } from "./app";
import { order } from "./order";

/** The upload intent becomes the order attachment in place. Never expose a public media row.
 * SET NULL retains the deletion receipt even when an account, order or service is physically removed. */
export const orderReference = pgTable("order_reference", {
  id: text("id").primaryKey(),
  buyerId: text("buyer_id").references(() => user.id, { onDelete: "set null" }),
  serviceId: text("service_id").references(() => service.id, { onDelete: "set null" }),
  orderId: text("order_id").references(() => order.id, { onDelete: "set null" }),
  requestId: text("request_id").notNull(),
  digest: text("digest").notNull(),
  filename: text("filename").notNull(),
  bytes: integer("bytes").notNull(),
  position: integer("position"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  lastWriteAt: timestamp("last_write_at", { withTimezone: true }).notNull().defaultNow(),
  readyAt: timestamp("ready_at", { withTimezone: true }),
  claimedAt: timestamp("claimed_at", { withTimezone: true }),
  expiresAt: timestamp("expires_at", { withTimezone: true }).default(sql`now() + interval '24 hours'`),
  retiredAt: timestamp("retired_at", { withTimezone: true }),
}, t => [
  unique("reference_retry_key").on(t.buyerId, t.serviceId, t.requestId),
  unique("reference_order_slot").on(t.orderId, t.position),
  index("reference_expiry_idx").on(t.expiresAt),
  index("reference_retired_idx").on(t.retiredAt).where(sql`${t.retiredAt} is not null`),
  check("reference_bytes", sql`${t.bytes} between 1 and 3145728`),
  check("reference_state", sql`(${t.claimedAt} is null and ${t.orderId} is null and ${t.position} is null and ${t.expiresAt} is not null)
    or (${t.claimedAt} is not null and ${t.readyAt} is not null and ${t.position} is not null and ${t.position} between 1 and 5)`),
]);
