import { evaluateCapability } from "@/lib/capabilities/policy";
import { resolveShopCapability, type ShopCapabilityContext } from "@/lib/capabilities/rollout-policy";
import { DEFAULT_SHOP_THEME, presetTheme, sameShopTheme, type ShopTheme } from "./theme";

export type ThemeAccess = "off" | "preset" | "accent";

/** Free gets the three bundled palettes; the registry entitlement gates independent accents. */
export function themeAccess(shop: ShopCapabilityContext & { isDemo: boolean }, environment: string | undefined,
  options?: Parameters<typeof evaluateCapability>[3]): ThemeAccess {
  if (shop.isDemo) return "off";
  const { definition, context } = resolveShopCapability("themes", shop, environment);
  if (!evaluateCapability({ ...definition, entitlement: null }, context, "write", options).allowed) return "off";
  return evaluateCapability(definition, context, "write", options).allowed ? "accent" : "preset";
}

export function visibleShopTheme(theme: ShopTheme, access: ThemeAccess): ShopTheme {
  if (access === "off") return DEFAULT_SHOP_THEME;
  return access === "preset" ? presetTheme(theme.preset) : theme;
}

export function maySaveShopTheme(theme: ShopTheme, access: ThemeAccess) {
  return access !== "off" && sameShopTheme(theme, visibleShopTheme(theme, access));
}
