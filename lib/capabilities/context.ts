import { and, eq, sql } from "drizzle-orm";
import { schema, type getDb } from "@/lib/db";
import type { CapabilityContext } from "./policy";
import type { CapabilityId } from "./registry";

/** Without a resource id, resolve the unique shop belonging to this authenticated user. */
export async function loadCapabilityContext(
  db: ReturnType<typeof getDb>, userId: string, creatorPageId?: string, capability?: CapabilityId,
): Promise<(CapabilityContext & { creatorPageId: string; isDemo: boolean; release: string | null; cohort: string | null }) | null> {
  const { capabilityRollout: rollout, capabilityCohort: member } = schema;
  const [row] = await db.select({
    creatorPageId: schema.creatorPage.id,
    isDemo: schema.creatorPage.isDemo,
    ownerUserId: schema.creatorPage.userId,
    plan: schema.user.plan,
    planUntil: schema.user.planUntil,
    userSuspendedAt: schema.user.suspendedAt,
    shopSuspendedAt: schema.creatorPage.suspendedAt,
    // Two primary-key lookups in the same snapshot as ownership/plan, including on sidebar reads.
    release: capability ? sql<string | null>`(select ${rollout.status} from ${rollout} where ${rollout.capability} = ${capability})` : sql<null>`null`,
    cohort: capability ? sql<string | null>`(select ${member.cohort} from ${member} where ${member.capability} = ${capability}
      and ${member.creatorPageId} = ${schema.creatorPage.id})` : sql<null>`null`,
  }).from(schema.creatorPage)
    .innerJoin(schema.user, eq(schema.user.id, schema.creatorPage.userId))
    .where(and(eq(schema.creatorPage.userId, userId), creatorPageId === undefined ? undefined : eq(schema.creatorPage.id, creatorPageId)))
    .limit(1);
  return row ? {
    creatorPageId: row.creatorPageId, isDemo: row.isDemo,
    release: row.release, cohort: row.cohort,
    userId, ownerUserId: row.ownerUserId, plan: row.plan, planUntil: row.planUntil,
    userSuspended: row.userSuspendedAt !== null, shopSuspended: row.shopSuspendedAt !== null,
    // Only resolveRollout may turn private store values into membership.
    inInternalCohort: false, inBetaCohort: false,
  } : null;
}
