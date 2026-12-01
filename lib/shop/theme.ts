export const SHOP_PRESETS = ["paper", "linen", "mist"] as const;
export const SHOP_ACCENTS = ["indigo", "clay", "teal"] as const;
export type ShopTheme = { version: 1; preset: (typeof SHOP_PRESETS)[number]; accent: (typeof SHOP_ACCENTS)[number] };
export const PRESET_ACCENT = { paper: "indigo", linen: "clay", mist: "teal" } as const satisfies Record<ShopTheme["preset"], ShopTheme["accent"]>;
export const DEFAULT_SHOP_THEME: ShopTheme = { version: 1, preset: "paper", accent: "indigo" };

export function sameShopTheme(a: ShopTheme, b: ShopTheme) {
  return a.preset === b.preset && a.accent === b.accent;
}

export function presetTheme(preset: ShopTheme["preset"]): ShopTheme {
  return { version: 1, preset, accent: PRESET_ACCENT[preset] };
}
