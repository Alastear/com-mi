import "server-only";
import { getDb } from "@/lib/db";
import { loadCapabilityContext } from "@/lib/capabilities/context";
import { DEFAULT_SHOP_THEME, sameShopTheme } from "./theme";
import { readShopTheme } from "./theme-schema";
import { themeAccess, visibleShopTheme } from "./theme-policy";

export async function loadShopThemeAccess(userId: string, creatorPageId?: string) {
  const shop = await loadCapabilityContext(getDb(), userId, creatorPageId, ["themes"]);
  return shop && { userId, creatorPageId: shop.creatorPageId, level: themeAccess(shop, process.env.APP_ENV) };
}

/** Only a presentation value leaves this read. Ownership comes from the shop row, never the visitor. */
export async function publicShopTheme(shop: { id: string; userId: string; isDemo: boolean; theme: unknown }) {
  const theme = readShopTheme(shop.theme);
  if (shop.isDemo || sameShopTheme(theme, DEFAULT_SHOP_THEME)) return DEFAULT_SHOP_THEME;
  // A rollout store outage must not take an artist's portfolio offline.
  const access = await loadShopThemeAccess(shop.userId, shop.id).catch(() => null);
  return visibleShopTheme(theme, access?.level ?? "off");
}
