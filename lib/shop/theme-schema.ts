import { z } from "zod";
import { DEFAULT_SHOP_THEME, SHOP_ACCENTS, SHOP_PRESETS, type ShopTheme } from "./theme";

const ShopThemeSchema = z.strictObject({ version: z.literal(1), preset: z.enum(SHOP_PRESETS), accent: z.enum(SHOP_ACCENTS) });
export const ThemeChange = z.strictObject({ theme: ShopThemeSchema, revision: z.string().regex(/^[a-f0-9]{32}$/) });

/** Stored JSON predates the editor. Unknown versions/keys never become style properties. */
export function readShopTheme(raw: unknown): ShopTheme {
  const parsed = ShopThemeSchema.safeParse(raw);
  return parsed.success ? parsed.data : DEFAULT_SHOP_THEME;
}
