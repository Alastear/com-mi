import { BETA_FREE_PRO } from "@/lib/billing/plans";
import { evaluateCapability } from "@/lib/capabilities/policy";
import { resolveShopCapability, type ShopCapabilityContext } from "@/lib/capabilities/rollout-policy";
import { isPresetForm, type BriefForm } from "./form";

export type BriefShop = ShopCapabilityContext & { isDemo: boolean; creatorPageId: string };
export type BriefAccess = "off" | "preset" | "custom";
export function briefAccess(shop: BriefShop, environment: string | undefined, now: Date, betaFreePro = BETA_FREE_PRO): BriefAccess {
  if (shop.isDemo) return "off";
  const { definition, context } = resolveShopCapability("custom_brief", shop, environment);
  const options = { now, betaFreePro };
  if (!evaluateCapability({ ...definition, entitlement: null }, context, "write", options).allowed) return "off";
  return evaluateCapability(definition, context, "write", options).allowed ? "custom" : "preset";
}
export function mayUseForm(level: BriefAccess, form: BriefForm) {
  return level === "custom" || (level === "preset" && isPresetForm(form));
}
