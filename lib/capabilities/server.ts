import "server-only";
import { requireSession } from "@/lib/auth-guard";
import { getDb } from "@/lib/db";
import { loadCapabilityContext } from "./context";
import { CapabilityAccessError } from "./authorize";
import { CAPABILITIES, type CapabilityId } from "./registry";
import { evaluateCapability, type CapabilityOperation } from "./policy";
import { resolveRollout } from "./rollout-policy";

/** userId comes from the authenticated session. Each capability gets its own current decision. */
export async function ownerCapabilityAccess<C extends CapabilityId>(userId: string, capabilities: readonly C[],
  creatorPageId?: string, operation: CapabilityOperation = "write") {
  const shop = await loadCapabilityContext(getDb(), userId, creatorPageId, capabilities.filter(id => CAPABILITIES[id].implemented));
  if (!shop) return null;
  const decisions = new Map(capabilities.map(id => {
    const rollout = shop.rollouts[id];
    const { definition, context } = resolveRollout(CAPABILITIES[id], shop, rollout?.status, rollout?.cohort ?? undefined, process.env.APP_ENV);
    return [id, evaluateCapability(definition, context, operation)] as const;
  }));
  return { scope: { userId, creatorPageId: shop.creatorPageId, isDemo: shop.isDemo }, decisions };
}

/**
 * Must be called inside each future query/action, before loading feature data or writing.
 * Only the authenticated ID comes from the session; ownership, plan and suspension are fresh.
 * Callers must also constrain every resource query/mutation to the returned creatorPageId.
 * No React cache: repeated mutations must not reuse an old entitlement snapshot.
 */
export async function requireCapability(
  capability: CapabilityId,
  creatorPageId?: string,
  operation: CapabilityOperation = "write",
) {
  const session = await requireSession();
  const access = await ownerCapabilityAccess(session.user.id, [capability], creatorPageId, operation);
  const decision = access?.decisions.get(capability);
  if (!access || !decision) throw new CapabilityAccessError("unauthorized");
  if (!decision.allowed) throw new CapabilityAccessError(decision.reason);
  return access.scope;
}
