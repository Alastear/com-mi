import { z } from "zod";
import { CAPABILITIES, type CapabilityDefinition, type CapabilityId } from "./registry";
import type { CapabilityContext } from "./policy";

// Public launch is a code release, not an admin toggle. No live/planned reset here.
export const PILOT_CAPABILITIES = ["crm", "analytics", "csv_export", "themes", "hide_badge", "custom_brief", "reference_uploads", "notification_outbox", "discord", "web_push", "waitlist", "listings", "auctions", "milestones"] as const;
export type PilotCapability = (typeof PILOT_CAPABILITIES)[number];
const common = { capability: z.enum(PILOT_CAPABILITIES), version: z.number().int().min(0).max(2147483646), reason: z.string().trim().min(5).max(500) };
export const RolloutInput = z.discriminatedUnion("kind", [
  z.object({ ...common, kind: z.literal("release"), status: z.enum(["internal", "beta", "paused"]) }),
  z.object({ ...common, kind: z.literal("cohort"), creatorPageId: z.string().min(1).max(150), cohort: z.enum(["internal", "beta", "revoked"]) }),
]);

export function resolveRollout(definition: CapabilityDefinition, context: CapabilityContext | null,
  status: string | undefined, cohort: string | undefined, environment: string | undefined) {
  if (!definition.implemented || !context) return { definition, context };
  const internalEnvironment = environment === "staging" || environment === "development";
  const state = status === "beta" || status === "paused" || status === "internal" ? status : definition.status;
  return {
    // Moving back to internal must not hide a pilot's already-owned records in production.
    definition: { ...definition, status: state === "internal" && !internalEnvironment ? "paused" as const : state },
    context: { ...context, inInternalCohort: internalEnvironment && cohort === "internal", inBetaCohort: cohort === "beta" },
  };
}

export type ShopCapabilityContext = CapabilityContext & { rollouts: Partial<Record<CapabilityId, { status: string; cohort: string | null }>> };

/** Public presentation and owner actions evaluate the same shop's current rollout and plan. */
export function resolveShopCapability(id: CapabilityId, shop: ShopCapabilityContext, environment: string | undefined) {
  const row = shop.rollouts[id];
  return resolveRollout(CAPABILITIES[id], shop, row?.status, row?.cohort ?? undefined, environment);
}
