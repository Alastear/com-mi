import { and, count, eq, isNull, sum } from "drizzle-orm";
import { getDb, schema } from "@/lib/db";
import { capacityUsageSql } from "@/lib/orders/capacity";
import { auctionCapacityReady } from "@/lib/auctions/store";
import { waitlistReady } from "@/lib/waitlist/server";

/** Optional suggestions for unpublished studios, based on what their artist has already set up. */

export type SetupStepId =
  | "identity"
  | "avatar"
  | "banner"
  | "service"
  | "portfolio"
  | "payout"
  | "terms";

export type SetupStep = {
  id: SetupStepId;
  done: boolean;
  href: string;
};

export type SetupProgress = {
  steps: SetupStep[];
};

export async function getSetupProgress(userId: string): Promise<SetupProgress | null> {
  const db = getDb();

  const page = await db.query.creatorPage.findFirst({
    where: eq(schema.creatorPage.userId, userId),
    columns: {
      id: true,
      tagline: true,
      bannerMediaId: true,
      avatarMediaId: true,
      promptpayId: true,
      tos: true,
      isPublished: true,
    },
  });
  // These are suggestions for a draft studio, never publication gates.
  if (!page || page.isPublished) return null;

  // นับสองอย่างพร้อมกัน — ไม่ต้องดึงแถวจริงมาเพราะใช้แค่ "มีไหม"
  const [[services], [portfolio]] = await Promise.all([
    db
      .select({ n: count() })
      .from(schema.service)
      .where(
        and(
          eq(schema.service.creatorPageId, page.id),
          isNull(schema.service.deletedAt),
          eq(schema.service.isActive, true),
        ),
      ),
    db
      .select({ n: count() })
      .from(schema.portfolioItem)
      .where(eq(schema.portfolioItem.creatorPageId, page.id)),
  ]);

  return { steps: [
    { id: "portfolio", done: portfolio.n > 0, href: "/portfolio" },
    { id: "identity", done: Boolean(page.tagline.trim()), href: "/shop#tagline" },
    { id: "avatar", done: Boolean(page.avatarMediaId), href: "/shop#shop-images" },
    { id: "banner", done: Boolean(page.bannerMediaId), href: "/shop#shop-images" },
    { id: "service", done: services.n > 0, href: "/services" },
    { id: "terms", done: page.tos.length > 0, href: "/shop#shop-terms" },
    { id: "payout", done: Boolean(page.promptpayId), href: "/settings?tab=payments" },
  ] };
}

/**
 * ตัวเลขสำหรับแดชบอร์ดและการ์ดโควตา
 *
 * รวมไว้ที่เดียวเพื่อยิงทีเดียวจบ — ก่อนหน้านี้แดชบอร์ดใช้ตัวเลขปลอมทั้งหมด
 * (พื้นที่ 96 MB, เมนู 5 รายการ) ซึ่งไม่ตรงกับของจริงของใครเลย
 */
export type CreatorStats = {
  usedSlots: number;
  reservedSlots: number;
  services: number;
  storageBytes: number;
};

export async function getCreatorStats(userId: string, pageId: string): Promise<CreatorStats> {
  const db = getDb();

  const [[services], [storage], capacity] = await Promise.all([
    db
      .select({ n: count() })
      .from(schema.service)
      .where(and(eq(schema.service.creatorPageId, pageId), isNull(schema.service.deletedAt))),
    // พื้นที่นับจากไฟล์ที่ผู้ใช้เป็นเจ้าของจริง ไม่ใช่ค่าคงที่
    db
      .select({ n: sum(schema.media.bytes) })
      .from(schema.media)
      .where(eq(schema.media.ownerUserId, userId)),
    Promise.all([waitlistReady(), auctionCapacityReady(true)]).then(([ready, auctions]) => db.execute<{ orders: number; reserved: number }>(
      capacityUsageSql(pageId, userId, ready, auctions),
    )),
  ]);

  const { orders, reserved } = capacity.rows[0] ?? { orders: 0, reserved: 0 };
  return {
    usedSlots: orders + reserved,
    reservedSlots: reserved,
    services: services.n,
    // sum() คืน null เมื่อไม่มีแถว และคืนเป็น string เพราะ bigint
    storageBytes: Number(storage.n ?? 0),
  };
}
