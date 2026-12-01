import "server-only";
import { eq } from "drizzle-orm";
import { cache } from "react";
import { getDb, schema } from "@/lib/db";
import { loadCapabilityContext } from "@/lib/capabilities/context";
import { DEFAULT_SHOP_THEME, sameShopTheme } from "./theme";
import { readShopTheme } from "./theme-schema";
import { themeAccess, visibleShopTheme } from "./theme-policy";
import { canHideShopCredit } from "./credit";

export async function loadShopAppearanceAccess(userId: string, creatorPageId?: string) {
  const shop = await loadCapabilityContext(getDb(), userId, creatorPageId, ["themes", "hide_badge"]);
  return shop && { userId, creatorPageId: shop.creatorPageId, theme: themeAccess(shop, process.env.APP_ENV),
    canHideCredit: canHideShopCredit(shop, process.env.APP_ENV) };
}

// The public shop can need both decisions in one render. Mutations use fresh context.
const readAccess = cache(loadShopAppearanceAccess);

/** null = no control for this shop; false = eligible, but its credit is visible. */
export async function readCreditSetting(access: Awaited<ReturnType<typeof loadShopAppearanceAccess>>) {
  if (!access?.canHideCredit) return null;
  const pref = await getDb().query.shopCreditPreference.findFirst({
    columns: { hidden: true }, where: eq(schema.shopCreditPreference.creatorPageId, access.creatorPageId),
  });
  return pref?.hidden ?? false;
}

export async function publicShopCreditHidden(shop: { id: string; userId: string; isDemo: boolean }) {
  if (shop.isDemo) return false;
  // Visible by default, including on a rollout or preference-store outage.
  return readAccess(shop.userId, shop.id).then(readCreditSetting).then(hidden => hidden === true).catch(() => false);
}

/** Only a presentation value leaves this read. Ownership comes from the shop row, never the visitor. */
export async function publicShopTheme(shop: { id: string; userId: string; isDemo: boolean; theme: unknown }) {
  const theme = readShopTheme(shop.theme);
  if (shop.isDemo || sameShopTheme(theme, DEFAULT_SHOP_THEME)) return DEFAULT_SHOP_THEME;
  // A rollout store outage must not take an artist's portfolio offline.
  const access = await readAccess(shop.userId, shop.id).catch(() => null);
  return visibleShopTheme(theme, access?.theme ?? "off");
}
