import { sql } from "drizzle-orm";
import { boolean, check, integer, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { creatorPage } from "./app";
import { user } from "./auth";

const time = (name: string) => timestamp(name, { withTimezone: true });

/** One destination per shop. Reconnecting creates a fresh identity, even for the same URL. */
export const discordConnection = pgTable("discord_connection", {
  id: text("id").primaryKey(),
  creatorPageId: text("creator_page_id").notNull().unique().references(() => creatorPage.id, { onDelete: "cascade" }),
  ownerUserId: text("owner_user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
  mode: text("mode").notNull(),
  encryptedTarget: text("encrypted_target").notNull(),
  keyVersion: integer("key_version").notNull(),
  suffix: text("suffix").notNull(),
  bucket: text("bucket").notNull(),
  version: integer("version").notNull().default(1),
  verifiedAt: time("verified_at"),
  enabled: boolean("enabled").notNull().default(false),
  lastSuccessAt: time("last_success_at"),
  lastErrorCode: text("last_error_code"),
}, t => [
  check("discord_mode", sql`${t.mode} in ('sandbox','discord')`),
  check("discord_verified", sql`not ${t.enabled} or ${t.verifiedAt} is not null`),
]);

/** An expiring reservation or provider cooldown. Shared even across reconnects. No webhook URL. */
export const discordBucket = pgTable("discord_bucket", {
  bucket: text("bucket").primaryKey(),
  token: text("token").notNull(),
  until: time("until").notNull(),
});
