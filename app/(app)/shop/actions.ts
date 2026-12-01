"use server";

import { eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getDb, schema } from "@/lib/db";
import { requireCreator } from "@/lib/auth-guard";
import { importGoogleAvatar } from "@/lib/media/google-avatar";
import { SOCIAL_PLATFORMS, parseSocialLink, socialKey } from "@/lib/shop/socials";
import { revalidatePublicShop } from "@/lib/shop/revalidate";

function refreshShop(handle: string | null | undefined) {
  revalidatePath("/shop");
  revalidatePath("/dashboard");
  revalidatePublicShop(handle);
}

const SHOP_STATUSES = ["open", "closed", "waitlist", "vacation"] as const;

const ShopSchema = z.object({
  displayName: z.string().trim().min(1).max(60),
  tagline: z.string().trim().max(160),
  about: z.string().trim().max(2000),
  statusNote: z.string().trim().max(120),
  status: z.enum(SHOP_STATUSES),
  slotsTotal: z.coerce.number().int().min(0).max(99),
  /** กรอกบรรทัดละข้อ */
  tos: z.string().max(4000),
});

export type SaveShopResult = { ok: true } | { ok: false; error: string } | undefined;

export async function saveShop(
  _prev: SaveShopResult,
  formData: FormData,
): Promise<SaveShopResult> {
  // ชั้นป้องกันจริง — proxy.ts ไม่ครอบ Server Action
  const { user } = await requireCreator();

  const parsed = ShopSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { ok: false, error: "invalid" };
  const v = parsed.data;

  const links: Array<{ platform: string; url: string }> = [];
  for (const platform of SOCIAL_PLATFORMS) {
    const value = formData.get(`social_${platform.key}`);
    if (typeof value !== "string") return { ok: false, error: "invalid_social" };
    const url = parseSocialLink(platform, value);
    if (url === null) return { ok: false, error: "invalid_social" };
    if (url) links.push({ platform: platform.label, url });
  }
  const [existing] = await getDb().select({ socials: schema.creatorPage.socials })
    .from(schema.creatorPage).where(eq(schema.creatorPage.userId, user.id)).limit(1);
  const preserved = (existing?.socials ?? []).filter(link =>
    !SOCIAL_PLATFORMS.some(platform => platform.key === socialKey(link.platform)));

  await getDb()
    .update(schema.creatorPage)
    .set({
      displayName: v.displayName,
      socials: [...preserved, ...links],
      tagline: v.tagline,
      about: v.about,
      status: v.status,
      statusNote: v.statusNote,
      slotsTotal: v.slotsTotal,
      tos: v.tos
        .split("\n")
        .map((l) => l.trim())
        .filter(Boolean),
      updatedAt: new Date(),
    })
    .where(eq(schema.creatorPage.userId, user.id));

  refreshShop(user.handle);
  return { ok: true };
}

export async function setPublished(isPublished: boolean) {
  const { user } = await requireCreator();
  let avatarImported = true;
  if (isPublished) {
    try { avatarImported = await importGoogleAvatar(user.id); }
    catch { avatarImported = false; }
  }

  await getDb()
    .update(schema.creatorPage)
    .set({ isPublished, updatedAt: new Date() })
    .where(eq(schema.creatorPage.userId, user.id));

  refreshShop(user.handle);
  return { avatarImported };
}
