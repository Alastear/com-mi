import { sql } from "drizzle-orm";
import { check, foreignKey, index, integer, jsonb, pgTable, primaryKey, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import type { Stage } from "@/lib/milestones/rules";
import { delivery, order, orderQuote, paymentRecord } from "./order";

const time = (name: string) => timestamp(name, { withTimezone: true });
const parent = () => text("order_id").notNull().references(() => order.id);
export const milestoneAgreement = pgTable("milestone_agreement_version", {
  id: text("id").primaryKey(), orderId: parent(),
  quoteId: text("quote_id").notNull().references(() => orderQuote.id),
  revision: integer("revision").notNull(), baseId: text("base_id"),
  stages: jsonb("stages").$type<Stage[]>().notNull(),
  totalCents: integer("total_cents").notNull(), depositCents: integer("deposit_cents").notNull(),
  currency: text("currency").notNull(), proposedBy: text("proposed_by").notNull(),
  proposedAt: time("proposed_at").notNull().default(sql`statement_timestamp()`),
  decision: text("decision"), decidedBy: text("decided_by"), decidedAt: time("decided_at"),
}, t => [
  uniqueIndex("milestone_revision").on(t.quoteId, t.revision),
  uniqueIndex("milestone_proposal").on(t.orderId).where(sql`${t.baseId} is not null and ${t.decision} is null`),
  index("milestone_versions").on(t.orderId, t.revision),
  check("milestone_terms", sql`${t.totalCents} between 200 and 50000000 and ${t.depositCents} between 0 and ${t.totalCents}
    and jsonb_array_length(${t.stages}) between 2 and 8 and ${t.revision}>=1 and (${t.revision}=1)=(${t.baseId} is null)`),
  check("milestone_decision", sql`(${t.decision} is null and ${t.decidedBy} is null and ${t.decidedAt} is null)
    or (${t.decision} is not null and ${t.decision} in ('accepted','declined','withdrawn') and ${t.decidedBy} is not null and ${t.decidedAt} is not null)`),
]);
export const orderMilestone = pgTable("order_milestone", {
  orderId: parent(), position: integer("position").notNull(),
  phase: text("phase").notNull().default("waiting"), used: integer("used").notNull().default(0),
  version: integer("version").notNull().default(0), startedAt: time("started_at"),
  preview: text("preview"), deliveryId: text("delivery_id"), files: jsonb("files").$type<string[]>(),
  approvedAt: time("approved_at"),
}, t => [
  primaryKey({ columns: [t.orderId, t.position] }),
  check("milestone_phase", sql`${t.position} between 1 and 8 and ${t.used} between 0 and 20
    and ${t.phase} in ('waiting','working','review','approved','released')
    and (${t.phase} in ('approved','released'))=(${t.approvedAt} is not null)
    and (${t.phase} in ('review','approved','released'))=(${t.preview} is not null and ${t.deliveryId} is not null and ${t.files} is not null)`),
]);
export const paymentAllocation = pgTable("payment_allocation", {
  paymentId: text("payment_id").notNull().references(() => paymentRecord.id),
  orderId: parent(), position: integer("position").notNull(),
  agreementId: text("agreement_id").notNull(),
  amountCents: integer("amount_cents").notNull(), createdAt: time("created_at").notNull().default(sql`statement_timestamp()`),
}, t => [
  primaryKey({ columns: [t.paymentId, t.position] }),
  foreignKey({ name: "allocation_agreement_fk", columns: [t.agreementId], foreignColumns: [milestoneAgreement.id] }),
  foreignKey({ name: "allocation_stage_fk", columns: [t.orderId, t.position], foreignColumns: [orderMilestone.orderId, orderMilestone.position] }),
  index("allocation_stage").on(t.orderId, t.position),
  check("allocation_positive", sql`${t.amountCents}>0 and ${t.amountCents}%100=0`),
]);
export const milestoneDelivery = pgTable("milestone_delivery", {
  deliveryId: text("delivery_id").primaryKey().references(() => delivery.id),
  orderId: parent(), position: integer("position").notNull(),
  agreementId: text("agreement_id").notNull(),
  releasedBy: text("released_by").notNull(), releasedAt: time("released_at").notNull().default(sql`statement_timestamp()`),
}, t => [
  uniqueIndex("milestone_release").on(t.orderId, t.position),
  foreignKey({ name: "release_agreement_fk", columns: [t.agreementId], foreignColumns: [milestoneAgreement.id] }),
  foreignKey({ name: "release_stage_fk", columns: [t.orderId, t.position], foreignColumns: [orderMilestone.orderId, orderMilestone.position] }),
]);
export const milestoneRefund = pgTable("milestone_refund", {
  id: text("id").primaryKey(), orderId: parent(), amountCents: integer("amount_cents").notNull(),
  reason: text("reason").notNull(), recordedBy: text("recorded_by").notNull(),
  recordedAt: time("recorded_at").notNull().default(sql`statement_timestamp()`),
}, t => [index("milestone_refund_order").on(t.orderId),
  check("refund_positive", sql`${t.amountCents}>0 and ${t.amountCents}%100=0 and length(trim(${t.reason})) between 1 and 300`)]);
