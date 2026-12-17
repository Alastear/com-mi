import { and, asc, desc, eq, ilike, inArray, isNull, or, sql } from "drizzle-orm";
import { getDb, schema } from "@/lib/db";
import { normalizeHandle } from "@/lib/handles";
import type { DiscoveryFilters } from "@/lib/shop/discovery";
import { publicShopTheme } from "@/lib/shop/appearance-server";
import { themeRevision } from "@/lib/shop/theme-sql";
import { cache } from "react";

/**
 * ⚠️ Next **ไม่ถอด** percent-encoding ให้ใน `params`
 *
 * `/@somchai/s/วาดภาพครึ่งตัว` มาถึงเป็น "%E0%B8%A7%E0%B8%B2..." ตรง ๆ
 * ถ้าเอาไปเทียบกับ slug ใน DB จะไม่มีวันตรง → หน้าเมนูภาษาไทยขึ้น 404 ทั้งหมด
 * ส่วน slug ภาษาอังกฤษไม่มีอะไรให้เข้ารหัส เลยผ่านฉลุยและปิดบั๊กนี้ไว้
 *
 * ถอดที่ชั้น query จุดเดียว เพราะ params ถูกอ่านหลายที่ (page, generateMetadata,
 * layout, opengraph-image) — ถ้าให้แต่ละที่ถอดเอง ลืมที่เดียวก็พังเฉพาะทางนั้น
 * ค่าที่ถอดแล้วส่งซ้ำได้ปลอดภัย: ข้อความไทยไม่มี % จึงไม่โดนถอดซ้ำ
 */
function decodeParam(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    // ลำดับ % ที่ผิดรูป (เช่น "%zz") ทำให้ decodeURIComponent โยน URIError
    // ปกติ Next ปัด URL แบบนั้นทิ้งเป็น 400 ตั้งแต่ก่อนถึงตรงนี้ แต่ฟังก์ชันนี้
    // ถูกเรียกจากที่อื่นที่ไม่ใช่ params ได้ด้วย — คืนค่าดิบให้ไปไม่เจอใน DB แล้ว 404
    return value;
  }
}

/**
 * Read model ของหน้าร้าน
 *
 * TODO Phase 0-late: ครอบด้วย `use cache` + `cacheTag('creator:'+handle)` เมื่อเปิด cacheComponents
 * แล้วเรียก `updateTag()` ทุกครั้งที่ครีเอเตอร์กด save (docs/01-architecture.md §2)
 * ตอนนี้ยังไม่เปิดเพราะ traffic ยังเป็นศูนย์ และ cache ที่ invalidate ผิดแก้ยากกว่าไม่มี cache
 *
 * ห้ามอ่าน cookies/headers ในไฟล์นี้ — ตอนใส่ 'use cache' จะพังทันที
 */

export type ShopService = Awaited<ReturnType<typeof getShopByHandle>> extends infer T
  ? T extends { services: infer S }
    ? S extends readonly (infer U)[]
      ? U
      : never
    : never
  : never;

const portfolioOrder = [
  desc(schema.portfolioItem.isFeatured),
  asc(schema.portfolioItem.sortOrder),
  asc(schema.portfolioItem.createdAt),
  asc(schema.portfolioItem.id),
];

export const getShopByHandle = cache(async function getShopByHandle(handle: string) {
  const db = getDb();

  const owner = await db.query.user.findFirst({
    /**
     * ⚠️ ไม่เอา `name` — เป็นชื่อบัญชี Google ซึ่งมักเป็นชื่อจริง
     *
     * ไม่มีหน้าไหนใช้มันเลย (หน้าสาธารณะใช้ `displayName` ของร้าน) แต่ object นี้
     * ถูกส่งทั้งก้อนเข้าคอมโพเนนต์ฝั่ง client มันจึงถูกฝังอยู่ใน HTML ให้ใครก็อ่านได้
     * ครีเอเตอร์ที่ตั้งชื่อร้านเป็นนามแฝงคือคนที่เดือดร้อนที่สุด — และแก้ `user.name`
     * ในเว็บนี้ไม่ได้ด้วย เป็นรูปแบบเดียวกับที่เลขพร้อมเพย์เคยหลุดมาแล้ว
     */
    columns: { id: true, image: true, handle: true },
    where: and(eq(schema.user.handle, normalizeHandle(handle)), isNull(schema.user.suspendedAt)),
  });
  if (!owner) return null;

  const page = await db.query.creatorPage.findFirst({
    where: eq(schema.creatorPage.userId, owner.id),
    /**
     * ⚠️ **ตัดข้อมูลรับเงินออกตั้งแต่ในคิวรี ไม่ใช่ตอนแสดงผล**
     *
     * บริการและบางฟิลด์ของร้านถูกส่งเข้า `<ServiceOrderFlow>` ซึ่งเป็น `"use client"`
     * ฟิลด์ที่ส่งไปจึงถูก serialize ลงไปใน payload ของหน้าและใครก็อ่านได้จาก view-source
     * เคยหลุดจริงบน production — `curl /@handle/s/<slug>` แล้วเจอเลข PromptPay
     * ของครีเอเตอร์ ซึ่งส่วนใหญ่คือเบอร์มือถือส่วนตัว
     *
     * หน้าที่ต้องใช้เลขจริงคือหน้าจ่ายเงินของออเดอร์ ซึ่งใช้ `getOrderForClient`
     * ที่จำกัดคอลัมน์ไว้แล้วและต้องเป็นคู่กรณีของออเดอร์นั้นถึงจะเรียกได้
     *
     * เลือกเฉพาะข้อมูลที่หน้าร้านใช้ รวมถึง relation ของบริการและไฟล์
     * คอลัมน์ใหม่ ชื่อไฟล์ต้นฉบับ และข้อมูลภายในของ storage จึงไม่ติดไปกับหน้าเว็บ
     */
    columns: {
      id: true, userId: true, displayName: true, tagline: true, about: true, socials: true, tos: true,
      status: true, statusNote: true, suspendedAt: true, isDemo: true, isPublished: true,
      currency: true, theme: true, slotsTotal: true, showQueuePublicly: true,
    },
    with: {
      banner: { columns: { url: true } },
      avatar: { columns: { url: true, access: true, contentType: true } },
      services: {
        columns: {
          id: true, slug: true, title: true, description: true, kind: true, mode: true, basePriceCents: true,
          deliveryDays: true, revisionsIncluded: true, depositPercent: true, includes: true,
        },
        where: and(eq(schema.service.isActive, true), isNull(schema.service.deletedAt)),
        orderBy: [asc(schema.service.sortOrder)],
        with: {
          cover: { columns: { url: true, access: true, contentType: true } },
          tiers: {
            columns: { id: true, label: true, priceDeltaCents: true },
            orderBy: [asc(schema.serviceTier.sortOrder)],
            with: { preview: { columns: { url: true } } },
          },
          options: {
            columns: { id: true, groupLabel: true, label: true, priceDeltaCents: true, priceMultiplierBp: true,
              inputType: true, maxQuantity: true },
            orderBy: [asc(schema.serviceOption.sortOrder)],
          },
        },
      },
      portfolio: {
        columns: { id: true, title: true, linkedServiceId: true, embedRef: true },
        orderBy: portfolioOrder,
        with: { media: { columns: { url: true, posterUrl: true, contentType: true, width: true, height: true, durationSeconds: true } } },
      },
    },
  });
  if (!page) return null;

  /**
   * ร้านที่ถูกระงับแสดงต่อคนนอกเป็น "ปิดรับงาน"
   *
   * แปลงที่ read model จุดเดียว ไม่ใช่ให้ทุกหน้าจำไปเช็คเอง — หน้าร้าน ป้ายสถานะ
   * และอะไรก็ตามที่ตัดสินใจจาก `status` จึงถูกต้องพร้อมกันโดยไม่ต้องแก้ทีละที่
   *
   * ใช้คำว่า "ปิดรับงาน" ไม่ใช่ "ถูกระงับ" — เรื่องระหว่างแพลตฟอร์มกับครีเอเตอร์
   * ไม่ใช่สิ่งที่ต้องประกาศให้ลูกค้าเก่าที่แวะเข้ามาดูออเดอร์ตัวเองเห็น
   * ส่วนค่าจริงยังอยู่ที่ `suspendedAt` ให้โค้ดที่ต้องรู้จริง ๆ อ่านได้
   */
  const status = page.suspendedAt ? "closed" : page.status;

  return { owner, ...page, status, theme: await publicShopTheme(page) };
});

const directoryVisibility = and(
  eq(schema.creatorPage.isPublished, true),
  eq(schema.creatorPage.isDemo, false),
  isNull(schema.creatorPage.suspendedAt),
)!;

/** Sitemap callers need one handle per studio, not portfolio or service data. */
export function publicShopHandles(limit: number) {
  return getDb().select({ handle: schema.user.handle }).from(schema.creatorPage)
    .innerJoin(schema.user, eq(schema.user.id, schema.creatorPage.userId))
    .where(and(directoryVisibility, isNull(schema.user.suspendedAt)))
    .orderBy(desc(schema.creatorPage.updatedAt), asc(schema.creatorPage.id))
    .limit(limit);
}

/**
 * ครีเอเตอร์ที่ขึ้นหน้าค้นหาได้
 *
 * ตัดร้านตัวอย่างออกด้วย `isDemo` — ร้าน seed มีไว้ให้กดดูจากหน้าแรกหน้าเดียว
 * ถ้าปล่อยขึ้นหน้าค้นหา marketplace จะดูเหมือนมีคนใช้ทั้งที่ยังไม่มี
 *
 * Fetch just the cover, first portfolio previews and a representative service.
 */
export async function listPublicShops(
  limit = 24,
  filter?: Partial<DiscoveryFilters>,
  offset = 0,
) {
  const db = getDb();

  const q = filter?.q?.trim();
  const kind = filter?.kind?.trim();
  const activeService = and(eq(schema.service.isActive, true), isNull(schema.service.deletedAt));

  /**
   * ค้นหาแบบ ILIKE บนชื่อร้านกับคำโปรย
   *
   * ⚠️ **นี่คือคอขวดตัวถัดไป และรู้ตัวไว้แล้ว**
   * `%คำ%` มี wildcard นำหน้า btree index จึงใช้ไม่ได้เลย ต้องอ่านทุกแถวเสมอ
   * ส่วนการ "เรียงและกรอง" มี creator_page_public_idx รองรับแล้ว
   * (วัดที่ 50,000 ร้าน: มี index อ่าน 24 แถว 0.04 ms · ไม่มี index อ่านทั้งตาราง)
   *
   * ไม่แก้ตอนนี้เพราะยังไม่รู้ว่าคนค้นด้วยคำแบบไหน และการเดาผิดแพงกว่ารอ
   * **จุดที่ต้องกลับมาแก้:** ร้านเผยแพร่แล้วเกิน ~5,000 หรือหน้าค้นหาช้าเกิน 300 ms
   * **วิธีแก้ที่เตรียมไว้:** เปิด pg_trgm แล้วทำ GIN index — รองรับ wildcard นำหน้า
   *   และตัดคำไทยได้ดีกว่า tsvector ที่ต้องมีพจนานุกรมแยก
   *     CREATE EXTENSION IF NOT EXISTS pg_trgm;
   *     CREATE INDEX creator_page_search_idx ON creator_page
   *       USING gin ((display_name || ' ' || tagline) gin_trgm_ops)
   *       WHERE is_published AND NOT is_demo;
   */
  const conditions = [directoryVisibility, inArray(schema.creatorPage.userId,
    db.select({ id: schema.user.id }).from(schema.user).where(isNull(schema.user.suspendedAt)))];
  const contains = (value: string) => `%${value.replace(/[\\%_]/g, "\\$&")}%`;
  if (filter?.open) conditions.push(eq(schema.creatorPage.status, "open"));
  if (q) {
    const pattern = contains(q);
    conditions.push(
      or(
        ilike(schema.creatorPage.displayName, pattern),
        ilike(schema.creatorPage.tagline, pattern),
        inArray(schema.creatorPage.userId, db.select({ id: schema.user.id })
          .from(schema.user).where(ilike(schema.user.handle, contains(q.replace(/^@(?=.)/, ""))))),
        inArray(schema.creatorPage.id, db.select({ id: schema.service.creatorPageId })
          .from(schema.service).where(and(activeService, ilike(schema.service.title, pattern), kind ? eq(schema.service.kind, kind) : undefined))),
      )!,
    );
  }
  if (kind) {
    /**
     * ⚠️ ต้องเป็น subquery ที่ **ไม่อ้างถึงตารางนอก**
     *
     * `exists()` ที่อ้าง `creatorPage.id` จากข้างในใช้ไม่ได้กับ `db.query.*`
     * เพราะ relational query ตั้ง alias ให้ตารางราก ชื่อเดิมจึงอ้างไม่ถึง
     * ("invalid reference to FROM-clause entry") — กับดักเดียวกับ `extras`
     *
     * แบบนี้เลือก id ของร้านที่มีเมนูชนิดนั้นออกมาก่อน แล้วค่อยกรอง
     * ยังเป็น SQL คำสั่งเดียวและไม่ทำให้ร้านซ้ำแบบ join
     */
    conditions.push(
      inArray(
        schema.creatorPage.id,
        db
          .selectDistinct({ id: schema.service.creatorPageId })
          .from(schema.service)
          .where(
            and(
              eq(schema.service.kind, kind),
              activeService,
            ),
          ),
      ),
    );
  }

  return db.query.creatorPage.findMany({
    where: and(...conditions),
    orderBy: [desc(schema.creatorPage.updatedAt), asc(schema.creatorPage.id)],
    limit, offset,
    columns: { id: true, displayName: true, tagline: true, status: true, currency: true },
    with: {
      user: { columns: { handle: true } },
      banner: { columns: { url: true } },
      avatar: { columns: { url: true } },
      services: {
        where: and(activeService, kind ? eq(schema.service.kind, kind) : undefined),
        orderBy: (s) => [
          ...(q ? [sql`case when ${ilike(s.title, contains(q))} then 0 else 1 end`] : []),
          asc(s.sortOrder), asc(s.id),
        ],
        limit: 1,
        columns: { title: true, basePriceCents: true },
        with: {
          cover: { columns: { url: true } },
          tiers: { orderBy: [asc(schema.serviceTier.priceDeltaCents)], limit: 1, columns: { priceDeltaCents: true } },
        },
      },
      portfolio: {
        orderBy: portfolioOrder,
        limit: 4,
        columns: { id: true, title: true },
        with: { media: { columns: { url: true, contentType: true, posterUrl: true } } },
      },
    },
  });
}

/** ใช้ตอนตัดสิน 404 ที่ layout — ตั้งใจให้เบาที่สุด ไม่ join อะไรเลย */
export async function shopExists(handle: string): Promise<boolean> {
  const db = getDb();
  const row = await db.query.user.findFirst({
    columns: { id: true },
    where: and(eq(schema.user.handle, normalizeHandle(handle)), isNull(schema.user.suspendedAt)),
  });
  return Boolean(row);
}

export async function getServiceBySlug(handle: string, slug: string) {
  const shop = await getShopByHandle(handle);
  if (!shop) return null;
  const wanted = decodeParam(slug);
  const svc = shop.services.find((s) => s.slug === wanted);
  return svc ? { shop, service: svc } : null;
}

/**
 * เมนูเดียวสำหรับหน้าแก้ไข — จำกัดด้วย userId ในคิวรีเดียว
 * ถ้าแยกเป็นอ่านก่อนแล้วค่อยเช็คเจ้าของทีหลัง จะพลาดได้ง่ายเวลามีคนแก้โค้ดต่อ
 */
export async function getOwnService(userId: string, serviceId: string) {
  const db = getDb();

  const page = await db.query.creatorPage.findFirst({
    columns: { id: true },
    where: eq(schema.creatorPage.userId, userId),
  });
  if (!page) return null;

  const svc = await db.query.service.findFirst({
    where: and(
      eq(schema.service.id, serviceId),
      eq(schema.service.creatorPageId, page.id),
      isNull(schema.service.deletedAt),
    ),
    with: {
      cover: true,
      tiers: { orderBy: [asc(schema.serviceTier.sortOrder)] },
      options: { orderBy: [asc(schema.serviceOption.sortOrder)] },
    },
  });
  return svc ?? null;
}

/** หน้าร้านของผู้ใช้ที่ล็อกอินอยู่ (ฝั่ง backoffice — เห็นทั้งที่ยังไม่ publish และ service ที่ปิดอยู่) */
export async function getOwnShop(userId: string) {
  const db = getDb();
  return db.query.creatorPage.findFirst({
    where: eq(schema.creatorPage.userId, userId),
    extras: (shop) => ({ themeRevision: themeRevision(shop.theme).as("theme_revision") }),
    with: {
      banner: true,
      avatar: true,
      services: {
        where: isNull(schema.service.deletedAt),
        orderBy: [asc(schema.service.sortOrder)],
        with: {
          cover: true,
          tiers: {
            orderBy: [asc(schema.serviceTier.sortOrder)],
            with: { preview: true },
          },
          options: { orderBy: [asc(schema.serviceOption.sortOrder)] },
        },
      },
      portfolio: {
        orderBy: portfolioOrder,
        with: { media: true },
      },
    },
  });
}

/**
 * รายชื่อร้านทั้งหมดสำหรับผู้ดูแล — **ไม่กรองอะไรเลย**
 *
 * ต่างจาก `listPublicShops` ตรงที่ต้องเห็นทุกอย่าง: ร้านที่ยังไม่เผยแพร่ ร้านตัวอย่าง
 * และร้านที่ถูกระงับ ถ้าใช้คิวรีของหน้าค้นหาซ้ำ ผู้ดูแลจะมองไม่เห็นร้านที่มีปัญหา
 * ซึ่งเป็นร้านชนิดเดียวที่เขาเปิดหน้านี้มาหา
 *
 * ดึงเลขรับเงินกับเบอร์ติดต่อมาด้วยโดยตั้งใจ — หน้านี้อยู่หลัง `requireAdmin()`
 * และเหตุผลเดียวที่ต้องติดต่อครีเอเตอร์คือตอนมีเรื่อง
 */
export async function listAllShopsForAdmin(limit = 100) {
  return getDb().query.creatorPage.findMany({
    orderBy: [desc(schema.creatorPage.updatedAt)],
    limit,
    columns: {
      id: true,
      displayName: true,
      status: true,
      isPublished: true,
      isDemo: true,
      contactPhone: true,
      promptpayId: true,
      updatedAt: true,
      suspendedAt: true,
      suspensionReason: true,
    },
    with: {
      user: {
        columns: {
          id: true, name: true, email: true, handle: true, role: true,
          createdAt: true, suspendedAt: true, suspensionReason: true,
        },
      },
    },
  });
}

/** บริการที่ยังเปิดอยู่ของครีเอเตอร์ — ใช้ให้เลือกตอนออกใบเชิญ */
export async function getServicesForPicker(userId: string) {
  const page = await getDb().query.creatorPage.findFirst({
    columns: { id: true },
    where: eq(schema.creatorPage.userId, userId),
  });
  if (!page) return [];
  return getDb().query.service.findMany({
    columns: { slug: true, title: true, deliveryDays: true, revisionsIncluded: true },
    where: and(
      eq(schema.service.creatorPageId, page.id),
      eq(schema.service.isActive, true),
      isNull(schema.service.deletedAt),
    ),
    orderBy: [asc(schema.service.sortOrder)],
  });
}
