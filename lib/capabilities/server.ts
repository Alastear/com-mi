import "server-only";
import { requireSession } from "@/lib/auth-guard";
import { getDb } from "@/lib/db";
import { loadCapabilityContext } from "./context";
import { CapabilityAccessError } from "./authorize";
import { CAPABILITIES, type CapabilityId } from "./registry";
import { evaluateCapability, type CapabilityOperation } from "./policy";
import { resolveRollout } from "./rollout-policy";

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
  const base = CAPABILITIES[capability];
  const shop = await loadCapabilityContext(getDb(), session.user.id, creatorPageId, base.implemented ? capability : undefined);
  if (!shop) throw new CapabilityAccessError("unauthorized");
  const { definition, context } = resolveRollout(base, shop, shop.release ?? undefined, shop.cohort ?? undefined, process.env.APP_ENV);
  const decision = evaluateCapability(definition, context, operation);
  if (!decision.allowed) throw new CapabilityAccessError(decision.reason);
  return { userId: session.user.id, creatorPageId: shop.creatorPageId, isDemo: shop.isDemo };
}
