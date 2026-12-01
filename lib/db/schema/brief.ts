import { foreignKey, integer, jsonb, pgTable, text, timestamp, unique } from "drizzle-orm/pg-core";
import type { BriefField, BriefForm } from "@/lib/briefs/form";
import { service } from "./app";
import { order } from "./order";

export const briefFormVersion = pgTable("brief_form_version", {
  id: text("id").primaryKey(),
  serviceId: text("service_id").notNull().references(() => service.id, { onDelete: "cascade" }),
  definition: jsonb("definition").$type<BriefForm>().notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, t => [unique("brief_version_service_key").on(t.serviceId, t.id)]);

/** The editable draft and the publication pointer live outside the public service payload. */
export const briefForm = pgTable("brief_form", {
  serviceId: text("service_id").primaryKey().references(() => service.id, { onDelete: "cascade" }),
  draft: jsonb("draft").$type<BriefForm>().notNull(),
  revision: integer("revision").notNull(),
  publishedVersionId: text("published_version_id"),
}, t => [foreignKey({ name: "brief_published_same_service", columns: [t.serviceId, t.publishedVersionId],
  foreignColumns: [briefFormVersion.serviceId, briefFormVersion.id] })]);

/** No FK to the live service/version: the order remains intelligible even after either is deleted. */
export const orderBriefSnapshot = pgTable("order_brief_snapshot", {
  orderId: text("order_id").primaryKey().references(() => order.id, { onDelete: "cascade" }),
  versionId: text("version_id").notNull(),
  fields: jsonb("fields").$type<BriefField[]>().notNull(),
});
