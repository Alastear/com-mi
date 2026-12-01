"use server";

import { revalidatePath } from "next/cache";
import { requireCreator } from "@/lib/auth-guard";
import { getDb } from "@/lib/db";
import { shopHref } from "@/lib/routes";
import { ThemeChange } from "@/lib/shop/theme-schema";
import { maySaveShopTheme } from "@/lib/shop/theme-policy";
import { loadShopAppearanceAccess } from "@/lib/shop/appearance-server";
import { saveShopThemeSql } from "@/lib/shop/theme-sql";

export async function saveShopTheme(input: unknown) {
  const { user } = await requireCreator();
  const parsed = ThemeChange.safeParse(input);
  if (!parsed.success) return { ok: false, error: "invalid" } as const;
  const { theme, revision } = parsed.data;
  const access = await loadShopAppearanceAccess(user.id);
  if (!access || !maySaveShopTheme(theme, access.theme)) return { ok: false, error: "denied" } as const;
  const { rows } = await getDb().execute<{ revision: string }>(saveShopThemeSql(access, theme, revision));
  if (!rows.length) return { ok: false, error: "conflict" } as const;
  revalidatePath("/settings");
  // Service detail pages also read the current shop on each request (no persistent data cache).
  if (user.handle) revalidatePath(shopHref(user.handle));
  return { ok: true, revision: rows[0].revision } as const;
}
