"use server";

import { revalidatePath } from "next/cache";
import { requireCreator } from "@/lib/auth-guard";
import { loadCapabilityContext } from "@/lib/capabilities/context";
import { getDb } from "@/lib/db";
import { shopHref } from "@/lib/routes";
import { shopCreditWrite } from "@/lib/shop/credit";

export async function setShopCreditHidden(hidden: unknown) {
  const { user } = await requireCreator();
  if (typeof hidden !== "boolean") return { ok: false, error: "invalid" } as const;
  const db = getDb();
  const shop = await loadCapabilityContext(db, user.id, undefined, ["hide_badge"]);
  const write = shop && shopCreditWrite(shop, hidden, process.env.APP_ENV);
  if (!write || !(await db.execute(write)).rows.length) return { ok: false, error: "denied" } as const;
  revalidatePath("/settings");
  if (user.handle) revalidatePath(shopHref(user.handle));
  return { ok: true } as const;
}
