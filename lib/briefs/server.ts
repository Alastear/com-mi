import "server-only";
import { and, eq, inArray, isNull } from "drizzle-orm";
import { getDb, schema } from "@/lib/db";
import { loadCapabilityContext } from "@/lib/capabilities/context";
import type { Dictionary } from "@/lib/i18n/dictionaries";
import { DraftSchema, FormSchema, legacyBrief, presetForm, publicBrief, type PublicBrief } from "./form";
import { briefAccess, mayUseForm } from "./policy";
import { briefStorageReadySql, type BriefGuard } from "./sql";

export async function briefContext(userId: string, pageId: string | undefined, serviceId: string) {
  const db = getDb();
  // The additive migration can precede enrolment or follow a code deployment. Until then the old form still works.
  const ready = await db.execute<{ready: boolean}>(briefStorageReadySql);
  if (!ready.rows[0]?.ready) return null;
  const shop = await loadCapabilityContext(db, userId, pageId, ["custom_brief"]);
  if (!shop) return null;
  const now = new Date();
  return { access: briefAccess(shop, process.env.APP_ENV, now), guard: { shop, serviceId, expired: !!shop.planUntil && shop.planUntil <= now } };
}

export type OrderBrief = { shown: PublicBrief; snapshot: null | {guard: BriefGuard; publishedId: string | null | undefined} };
export async function readOrderBrief(userId: string, pageId: string, serviceId: string, t: Dictionary): Promise<OrderBrief> {
  const ctx = await briefContext(userId, pageId, serviceId);
  const legacy = legacyBrief(t);
  if (!ctx) return { shown: legacy, snapshot: null };
  if (ctx.access === "off") return { shown: legacy, snapshot: { guard: ctx.guard, publishedId: undefined } };
  const { briefForm: b, briefFormVersion: v } = schema;
  const [row] = await getDb().select({ id: v.id, definition: v.definition }).from(b)
    .innerJoin(v, and(eq(v.id, b.publishedVersionId), eq(v.serviceId, b.serviceId)))
    .innerJoin(schema.service, and(eq(schema.service.id, b.serviceId), eq(schema.service.creatorPageId, pageId),
      eq(schema.service.isActive, true), isNull(schema.service.deletedAt)))
    .innerJoin(schema.creatorPage, and(eq(schema.creatorPage.id, schema.service.creatorPageId), eq(schema.creatorPage.isPublished, true),
      isNull(schema.creatorPage.suspendedAt), inArray(schema.creatorPage.status, ["open", "waitlist"])))
    .where(eq(b.serviceId, serviceId)).limit(1);
  const definition = row && FormSchema.parse(row.definition);
  return { shown: definition && mayUseForm(ctx.access, definition) ? publicBrief(row.id, definition.fields, t) : legacy,
    snapshot: { guard: ctx.guard, publishedId: row?.id ?? null } };
}

/** Called only after getOwnService has scoped the service to this signed-in owner. */
export async function readBriefEditor(userId: string, pageId: string, serviceId: string) {
  const ctx = await briefContext(userId, pageId, serviceId);
  if (!ctx || ctx.access === "off") return null;
  const { briefForm: b, briefFormVersion: v } = schema;
  const [row] = await getDb().select({ draft: b.draft, revision: b.revision, published: v.definition }).from(b)
    .innerJoin(schema.service, and(eq(schema.service.id, b.serviceId), eq(schema.service.creatorPageId, pageId)))
    .leftJoin(v, and(eq(v.id, b.publishedVersionId), eq(v.serviceId, b.serviceId))).where(eq(b.serviceId, serviceId)).limit(1);
  const draft = row ? DraftSchema.parse(row.draft) : presetForm("general");
  return { access: ctx.access, draft, revision: row?.revision ?? 0,
    hasPublished: !!row?.published && mayUseForm(ctx.access, row.published),
    matchesPublished: !!row?.published && JSON.stringify(FormSchema.parse(row.published)) === JSON.stringify(draft) };
}
