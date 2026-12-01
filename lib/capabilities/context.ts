import { and, eq, inArray, sql } from "drizzle-orm";
import { schema, type getDb } from "@/lib/db";
import type { CapabilityContext } from "./policy";
import type { CapabilityId } from "./registry";

type Rollouts = Partial<Record<CapabilityId, { status: string; cohort: string | null }>>;

/** Without a resource id, resolve the unique shop belonging to this authenticated user. */
export async function loadCapabilityContext(
  db: ReturnType<typeof getDb>, userId: string, creatorPageId?: string, capabilities: CapabilityId[] = [],
): Promise<(CapabilityContext & { creatorPageId: string; isDemo: boolean; rollouts: Rollouts }) | null> {
  const { capabilityRollout: rollout, capabilityCohort: member } = schema;
  const [row] = await db.select({
    creatorPageId: schema.creatorPage.id,
    isDemo: schema.creatorPage.isDemo,
    ownerUserId: schema.creatorPage.userId,
    plan: schema.user.plan,
    planUntil: schema.user.planUntil,
    userSuspendedAt: schema.user.suspendedAt,
    shopSuspendedAt: schema.creatorPage.suspendedAt,
    // Only the requested features for this shop, in the same round trip as ownership and plan.
    rollouts: capabilities.length ? sql<Rollouts>`coalesce((select jsonb_object_agg(${rollout.capability},
      jsonb_build_object('status', ${rollout.status}, 'cohort', ${member.cohort}))
      from ${rollout} left join ${member} on ${member.capability} = ${rollout.capability} and ${member.creatorPageId} = ${schema.creatorPage.id}
      where ${inArray(rollout.capability, capabilities)}), '{}'::jsonb)` : sql<Rollouts>`'{}'::jsonb`,
  }).from(schema.creatorPage)
    .innerJoin(schema.user, eq(schema.user.id, schema.creatorPage.userId))
    .where(and(eq(schema.creatorPage.userId, userId), creatorPageId === undefined ? undefined : eq(schema.creatorPage.id, creatorPageId)))
    .limit(1);
  return row ? {
    creatorPageId: row.creatorPageId, isDemo: row.isDemo,
    rollouts: row.rollouts,
    userId, ownerUserId: row.ownerUserId, plan: row.plan, planUntil: row.planUntil,
    userSuspended: row.userSuspendedAt !== null, shopSuspended: row.shopSuspendedAt !== null,
    // Only resolveRollout may turn private store values into membership.
    inInternalCohort: false, inBetaCohort: false,
  } : null;
}
