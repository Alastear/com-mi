import { sql } from "drizzle-orm";
import { check, integer, pgTable, text, timestamp, unique } from "drizzle-orm/pg-core";
import { creatorPage } from "./app";
import { session, user } from "./auth";

/** One opt-in per browser session. A fresh opt-in always gets a new id, even for a reused endpoint. */
export const pushSubscription = pgTable("push_subscription", {
  id: text("id").primaryKey(),
  sessionId: text("session_id").notNull().unique().references(() => session.id, { onDelete: "cascade" }),
  ownerUserId: text("owner_user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
  creatorPageId: text("creator_page_id").notNull().references(() => creatorPage.id, { onDelete: "cascade" }),
  slot: integer("slot").notNull(),
  mode: text("mode").notNull(),
  endpointHash: text("endpoint_hash").notNull().unique(),
  encryptedTarget: text("encrypted_target").notNull(),
  keyVersion: integer("key_version").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  lastSuccessAt: timestamp("last_success_at", { withTimezone: true }),
  lastErrorCode: text("last_error_code"),
}, t => [
  check("push_mode", sql`${t.mode} in ('sandbox','web_push')`),
  check("push_slot", sql`${t.slot} between 1 and 5`),
  unique("push_owner_slot").on(t.ownerUserId, t.slot),
]);
