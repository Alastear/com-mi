"use server";

import { and, eq, isNull } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { getDb, schema } from "@/lib/db";
import { newId } from "@/lib/db/id";
import { orphanUnreferenced } from "@/lib/media/references";
import { lockStorage } from "@/lib/uploads/intent";
import { requireCreator } from "@/lib/auth-guard";
import { getLocale } from "@/lib/i18n/server";
import { getDictionary } from "@/lib/i18n/dictionaries";
import { effectivePlan, PLANS, type PlanId } from "@/lib/billing/plans";
import { ensureShop } from "@/lib/shop/ensure";
import { slugify, uniqueSlug } from "@/lib/services/slug";
import { dynamicHref, serviceHref } from "@/lib/routes";
import { revalidatePublicShop } from "@/lib/shop/revalidate";
import { SERVICE_KINDS, SERVICE_MODES } from "@/lib/types";
import { BP_ONE, MAX_MULTIPLIER_BP } from "@/lib/orders/pricing";

/** หน้าร้านของผู้ใช้ + slug ที่ถูกใช้ไปแล้ว — ทุก action ต้องผ่านตรงนี้ก่อนแตะข้อมูล */
async function ownPage(userId: string) {
  const page = await getDb().query.creatorPage.findFirst({
    columns: { id: true },
    where: eq(schema.creatorPage.userId, userId),
    with: {
      services: {
        columns: { id: true, slug: true, deletedAt: true },
      },
    },
  });
  if (!page) throw new Error("no_shop");
  return page;
}

/** ยืนยันว่า service นี้เป็นของผู้ใช้จริง ก่อนแก้หรือลบ */
async function assertOwned(userId: string, serviceId: string): Promise<string> {
  const page = await ownPage(userId);
  const owned = page.services.some((s) => s.id === serviceId);
  if (!owned) throw new Error("not_found");
  return page.id;
}

export async function createService() {
  const { user } = await requireCreator();
  await ensureShop(user.id, user.handle);
  const page = await ownPage(user.id);

  const live = page.services.filter((s) => !s.deletedAt);
  const plan = effectivePlan((user.plan ?? "free") as PlanId);
  if (live.length >= PLANS[plan].limits.services) redirect("/services");

  const t = getDictionary(await getLocale());
  const id = newId("svc");

  await getDb().insert(schema.service).values({
    id,
    creatorPageId: page.id,
    slug: uniqueSlug(slugify(t.service.newTitle), live.map((s) => s.slug)),
    title: t.service.newTitle,
    sortOrder: live.length,
    // เริ่มเป็นปิดไว้ก่อน — ไม่ให้เมนูเปล่า ๆ โผล่บนหน้าร้านทันทีที่กดเพิ่ม
    isActive: false,
  });

  revalidatePath("/services");
  redirect(dynamicHref(`/services/${id}`));
}

const TierSchema = z.object({
  id: z.string().optional(),
  label: z.string().trim().min(1).max(60),
  priceDeltaCents: z.number().int().min(0).max(100_000_00),
});

const OptionSchema = z
  .object({
    id: z.string().optional(),
    groupLabel: z.string().trim().max(60).default(""),
    label: z.string().trim().min(1).max(60),
    priceDeltaCents: z.number().int().min(0).max(100_000_00),
    /**
     * ตัวคูณเป็น basis point — 0 = ตัวเลือกแบบบวกเงินตามปกติ
     * ขั้นต่ำ 10001 เพราะ x1 พอดีคือไม่คิดเพิ่ม ซึ่งควรตั้งเป็น 0 แทน
     */
    priceMultiplierBp: z
      .number()
      .int()
      .min(0)
      .max(MAX_MULTIPLIER_BP)
      .default(0)
      .refine((n) => n === 0 || n > BP_ONE, { message: "multiplier_too_low" }),
    inputType: z.enum(["checkbox", "quantity"]),
    maxQuantity: z.number().int().min(1).max(99).nullable(),
  })
  /**
   * ตัวเลือกหนึ่งอันเป็นได้อย่างเดียว — บวกเงิน หรือ คูณ
   *
   * ถ้าปล่อยให้เป็นทั้งคู่ ครีเอเตอร์จะตั้งค่าที่ตัวเองอธิบายให้ลูกค้าไม่ถูก
   * และ quoteOrder ก็จะข้ามราคาบวกไปเงียบ ๆ (ตัวคูณถูกตรวจก่อน) กลายเป็นเงินหาย
   */
  .transform((o) =>
    o.priceMultiplierBp > 0
      ? { ...o, priceDeltaCents: 0, inputType: "checkbox" as const, maxQuantity: null }
      : o,
  );

const SaveSchema = z.object({
  id: z.string().min(1),
  title: z.string().trim().min(1).max(80),
  description: z.string().trim().max(2000),
  slug: z.string().trim().max(60),
  kind: z.enum(SERVICE_KINDS),
  mode: z.enum(SERVICE_MODES),
  // ฟอร์มรับเป็นบาท แต่ DB เก็บเป็นสตางค์ — ปัดเศษทิ้งเพื่อไม่ให้มีสตางค์ค้าง
  basePriceCents: z.coerce.number().min(0).max(1_000_000).transform((b) => Math.round(b) * 100),
  deliveryDays: z.coerce.number().int().min(1).max(365),
  revisionsIncluded: z.coerce.number().int().min(0).max(99),
  /**
   * ⚠️ optional โดยตั้งใจ ไม่ใช่ `.default(0)` — ฟอร์มที่ค้างอยู่ในแท็บก่อนมีช่องนี้
   * จะส่งมาโดยไม่มีค่า ถ้าตีเป็น 0 การกดบันทึกครั้งนั้นจะล้างมัดจำ 50% ทิ้งเงียบ ๆ
   * ไม่มีค่า = ไม่แตะคอลัมน์
   */
  depositPercent: z.coerce.number().int().min(0).max(100).optional(),
  includes: z.string().max(2000),
  isActive: z.coerce.boolean(),
  tiers: z.string().transform((s, ctx) => {
    const parsed = z.array(TierSchema).max(10).safeParse(JSON.parse(s || "[]"));
    if (!parsed.success) ctx.addIssue({ code: "custom", message: "tiers" });
    return parsed.success ? parsed.data : [];
  }),
  options: z.string().transform((s, ctx) => {
    const parsed = z.array(OptionSchema).max(20).safeParse(JSON.parse(s || "[]"));
    if (!parsed.success) ctx.addIssue({ code: "custom", message: "options" });
    return parsed.success ? parsed.data : [];
  }),
});

export type SaveServiceResult = { ok: true; slug: string } | { ok: false } | undefined;

export async function saveService(
  _prev: SaveServiceResult,
  formData: FormData,
): Promise<SaveServiceResult> {
  const { user } = await requireCreator();

  const raw = Object.fromEntries(formData);
  const parsed = SaveSchema.safeParse({ ...raw, isActive: raw.isActive === "on" });
  if (!parsed.success) return { ok: false };
  const v = parsed.data;

  await assertOwned(user.id, v.id);
  const page = await ownPage(user.id);
  const db = getDb();

  // slug ต้องไม่ชนกับเมนูอื่นในร้านเดียวกัน (unique index บังคับอยู่แล้ว แต่ error หน้าตาแย่)
  const others = page.services.filter((s) => s.id !== v.id).map((s) => s.slug);
  const slug = uniqueSlug(slugify(v.slug) || slugify(v.title), others);

  await db
    .update(schema.service)
    .set({
      title: v.title,
      description: v.description,
      slug,
      kind: v.kind,
      mode: v.mode,
      basePriceCents: v.basePriceCents,
      deliveryDays: v.deliveryDays,
      revisionsIncluded: v.revisionsIncluded,
      ...(v.depositPercent !== undefined ? { depositPercent: v.depositPercent } : {}),
      includes: v.includes
        .split("\n")
        .map((l) => l.trim())
        .filter(Boolean)
        .slice(0, 20),
      isActive: v.isActive,
      updatedAt: new Date(),
    })
    .where(eq(schema.service.id, v.id));

  await syncRows(v.id, v.tiers, v.options);

  revalidatePath("/services");
  revalidatePath(`/services/${v.id}`);
  revalidatePublicShop(user.handle);
  if (user.handle) {
    revalidatePath(serviceHref(user.handle, slug));
    const oldSlug = page.services.find((s) => s.id === v.id)?.slug;
    if (oldSlug && oldSlug !== slug) revalidatePath(serviceHref(user.handle, oldSlug));
  }
  return { ok: true, slug };
}

/**
 * เขียนทับ tiers/options ให้ตรงกับที่ส่งมา
 *
 * ตั้งใจ update แถวที่มี id เดิมแทนที่จะลบทิ้งแล้ว insert ใหม่ทั้งหมด —
 * ออเดอร์ใน Phase 1b จะอ้าง tier id ไว้ ถ้า id เปลี่ยนทุกครั้งที่กดบันทึก
 * ประวัติออเดอร์เก่าจะชี้ไปยังแถวที่ไม่มีอยู่แล้ว
 */
async function syncRows(
  serviceId: string,
  tiers: z.infer<typeof TierSchema>[],
  options: z.infer<typeof OptionSchema>[],
) {
  const db = getDb();

  const [oldTiers, oldOptions] = await Promise.all([
    db.query.serviceTier.findMany({
      columns: { id: true },
      where: eq(schema.serviceTier.serviceId, serviceId),
    }),
    db.query.serviceOption.findMany({
      columns: { id: true },
      where: eq(schema.serviceOption.serviceId, serviceId),
    }),
  ]);

  /**
   * ⚠️ id ที่ส่งมาต้องเป็นของบริการนี้เท่านั้น
   *
   * ฟอร์มส่ง id ของ tier/option มาในช่อง JSON ที่ซ่อนไว้ ถ้าเชื่อ id ดิบ ๆ
   * ครีเอเตอร์คนหนึ่งจะยัด id ของร้านคนอื่นเข้ามาแล้ว **แก้ราคาเมนูของคนอื่นได้**
   * และ id พวกนั้นหาไม่ยากเลย — มันอยู่ใน payload ของหน้าร้านสาธารณะอยู่แล้ว
   *
   * ผลที่ตามมาไม่ใช่แค่หน้าตาเพี้ยน: `createOrder` คิดราคาใหม่จากแถวเหล่านี้เสมอ
   * ลูกค้ารายถัดไปของเหยื่อจึงถูกคิดเงินตามตัวเลขของคนที่ยัดเข้ามา
   *
   * กฎเดียวกันนี้เขียนไว้แล้วที่ `lib/media/actions.ts` — ทำที่นั่นแต่ลืมที่นี่
   */
  const ownTierIds = new Set(oldTiers.map((r) => r.id));
  const ownOptionIds = new Set(oldOptions.map((r) => r.id));
  const safeTiers = tiers.map((t) => (t.id && ownTierIds.has(t.id) ? t : { ...t, id: undefined }));
  const safeOptions = options.map((o) =>
    o.id && ownOptionIds.has(o.id) ? o : { ...o, id: undefined },
  );

  const keptTiers = new Set(safeTiers.map((t) => t.id).filter(Boolean));
  const keptOptions = new Set(safeOptions.map((o) => o.id).filter(Boolean));

  const work: Promise<unknown>[] = [];

  for (const row of oldTiers) {
    if (!keptTiers.has(row.id)) {
      work.push(db.delete(schema.serviceTier).where(eq(schema.serviceTier.id, row.id)));
    }
  }
  for (const row of oldOptions) {
    if (!keptOptions.has(row.id)) {
      work.push(db.delete(schema.serviceOption).where(eq(schema.serviceOption.id, row.id)));
    }
  }

  safeTiers.forEach((t, i) => {
    const values = { label: t.label, priceDeltaCents: t.priceDeltaCents, sortOrder: i };
    work.push(
      t.id
        ? db
            .update(schema.serviceTier)
            .set(values)
            // จำกัดด้วย serviceId ซ้ำอีกชั้น — กรองข้างบนพลาดเมื่อไรตรงนี้ยังกันไว้
            .where(and(eq(schema.serviceTier.id, t.id), eq(schema.serviceTier.serviceId, serviceId)))
        : db.insert(schema.serviceTier).values({ id: newId("tier"), serviceId, ...values }),
    );
  });

  safeOptions.forEach((o, i) => {
    const values = {
      groupLabel: o.groupLabel,
      label: o.label,
      priceDeltaCents: o.priceDeltaCents,
      priceMultiplierBp: o.priceMultiplierBp,
      inputType: o.inputType,
      // เก็บ maxQuantity เฉพาะตอนเป็นแบบเลือกจำนวน — ไม่งั้นค่าค้างจากตอนสลับชนิด
      maxQuantity: o.inputType === "quantity" ? (o.maxQuantity ?? 5) : null,
      sortOrder: i,
    };
    work.push(
      o.id
        ? db
            .update(schema.serviceOption)
            .set(values)
            .where(
              and(eq(schema.serviceOption.id, o.id), eq(schema.serviceOption.serviceId, serviceId)),
            )
        : db.insert(schema.serviceOption).values({ id: newId("opt"), serviceId, ...values }),
    );
  });

  await Promise.all(work);
}

export async function setServiceCover(serviceId: string, mediaId: string) {
  const { user } = await requireCreator();
  await assertOwned(user.id, serviceId);
  const db = getDb();

  const owned = await db.query.media.findFirst({
    columns: { id: true },
    where: and(eq(schema.media.id, mediaId), eq(schema.media.ownerUserId, user.id),
      eq(schema.media.access, "public"), eq(schema.media.kind, "service_cover"), isNull(schema.media.orderId)),
  });
  if (!owned) throw new Error("not_found");

  /**
   * ผูกปกใหม่ ปลดปกเก่า — ในทรานแซกชันเดียว (เหตุผลเดียวกับ `setShopImage`)
   * เดิมปกเก่าค้างเป็น linked ตลอดไป ไฟล์ไม่เคยถูกเก็บกวาดและกินโควตา
   */
  await db.batch([
    // เรียง batch ที่แตะการอ้างถึงไฟล์ของคนนี้ — เหตุผลอยู่ที่ `orphanUnreferenced`
    lockStorage(user.id),
    db
      .update(schema.service)
      .set({ coverMediaId: mediaId, updatedAt: new Date() })
      .where(eq(schema.service.id, serviceId)),
    db.update(schema.media).set({ status: "linked", orphanedAt: null }).where(eq(schema.media.id, mediaId)),
    orphanUnreferenced(user.id),
  ]);

  revalidatePath(`/services/${serviceId}`);
  revalidatePublicShop(user.handle);
}

/**
 * ลบแบบ soft delete — ออเดอร์เก่าอ้างถึง service นี้อยู่ จึงลบแถวจริงไม่ได้
 * slug ถูกปล่อยว่างไว้ให้ชื่อเดิมกลับมาใช้ซ้ำได้ (unique index ครอบ (page, slug))
 */
export async function deleteService(serviceId: string) {
  const { user } = await requireCreator();
  await assertOwned(user.id, serviceId);
  const db = getDb();

  /**
   * ลบเมนู + ปลดปก ในทรานแซกชันเดียว (เหตุผลเดียวกับ `setServiceCover`)
   * เดิมลบเมนูแล้วปกค้างเป็น linked ตลอดไป — ไม่มีหน้าไหนแสดงมันอีกแต่ยังกินโควตา
   * `orphanUnreferenced` ต้องมาหลังคำสั่งที่ตั้ง `deleted_at` ถึงจะเห็นว่าปกหลุดแล้ว
   * (`mediaReferencedSql` ไม่นับเมนูที่ลบแล้ว — ดูเหตุผลที่ lib/media/references.ts)
   */
  await db.batch([
    // เรียง batch ที่แตะการอ้างถึงไฟล์ของคนนี้ — เหตุผลอยู่ที่ `orphanUnreferenced`
    lockStorage(user.id),
    db
      .update(schema.service)
      .set({
        deletedAt: new Date(),
        isActive: false,
        slug: `deleted-${serviceId}`,
        updatedAt: new Date(),
      })
      .where(and(eq(schema.service.id, serviceId), isNull(schema.service.deletedAt))),
    orphanUnreferenced(user.id),
  ]);

  revalidatePath("/services");
  revalidatePublicShop(user.handle);
  redirect("/services");
}
