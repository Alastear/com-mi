import { and, asc, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { getDb, schema } from "@/lib/db";
import { isOrderCode } from "@/lib/orders/code";
import { isInviteToken } from "@/lib/orders/invite-token";

/**
 * Read model ของออเดอร์
 *
 * ⚠️ ฝั่งลูกค้าใช้ **whitelist** ไม่ใช่ตัดคอลัมน์ลับออกทีหลัง
 * เพราะถ้าเพิ่มคอลัมน์ลับใหม่ในอนาคต แบบ blacklist จะหลุดออกไปทันทีโดยไม่มีใครรู้
 * ส่วนแบบนี้ต้องเดินมาเติมชื่อคอลัมน์เองถึงจะโผล่ (ตอนนี้ที่ต้องกันคือ `privateNote`)
 *
 * ⚠️ กฎ whitelist ใช้กับ `with:` ด้วย ไม่ใช่แค่คอลัมน์ชั้นบน
 * แถวที่ join มาก็ข้าม boundary ไปฝั่ง client เหมือนกัน — `delivery` ต้องไม่พก
 * อะไรที่ชี้ตำแหน่งไฟล์จริงติดไปด้วย
 *
 * `with` เขียนซ้ำในแต่ละฟังก์ชันโดยตั้งใจ — ดึงออกไปเป็นตัวแปรกลางแล้ว
 * TypeScript จะขยาย `columns: { title: true }` เป็น `boolean` ทำให้ type
 * ของผลลัพธ์กลายเป็น optional ทั้งก้อน แล้วโค้ดที่เรียกใช้พังหมด
 */

/** ออเดอร์ที่ผู้ใช้คนนี้เป็น "ลูกค้า" — ใช้ในหน้า /my/requests */
export async function getOrderForClient(code: string, clientUserId: string) {
  // กันการยิง query ด้วย code มั่ว ๆ ทีละพันครั้ง
  if (!isOrderCode(code)) return null;

  return (await getDb().query.order.findFirst({
    where: and(eq(schema.order.code, code), eq(schema.order.clientUserId, clientUserId)),
    columns: {
      id: true,
      code: true,
      approvedPreviewId: true,
      status: true,
      currency: true,
      subtotalCents: true,
      addonsCents: true,
      discountCents: true,
      totalCents: true,
      amountPaidCents: true,
      depositCents: true,
      revisionsUsed: true,
      revisionsAllowed: true,
      tosSnapshot: true,
      acceptedTosAt: true,
      dueAt: true,
      // ไม่ใช่ข้อมูลลับ — ใช้ตัดสินว่ากำหนดส่งเริ่มนับแล้วหรือยัง (ป้ายเลยกำหนดฝั่งลูกค้า)
      depositMetAt: true,
      quoteExpiresAt: true,
      isPublicInQueue: true,
      createdAt: true,
      completedAt: true,
      // รุ่นของหน้า — ปุ่มเปลี่ยนสถานะส่งกลับไปให้ `transitionOrder` จับแท็บค้าง (lib/orders/version.ts)
      updatedAt: true,
    },
    with: {
      items: { orderBy: [asc(schema.orderItem.sortOrder)] },
      answers: { orderBy: [asc(schema.orderAnswer.sortOrder)] },
      service: { columns: { slug: true, title: true, deliveryDays: true } },
      page: {
        columns: {
          id: true,
          displayName: true,
          userId: true,
          // ฝั่งลูกค้าต้องใช้สร้าง QR — เป็นข้อมูลที่ครีเอเตอร์ตั้งใจเปิดเผยให้คนจ่าย
          promptpayType: true,
          promptpayId: true,
          promptpayName: true,
          bankName: true,
          bankAccountNumber: true,
          bankAccountName: true,
          trueWalletPhone: true,
          trueWalletName: true,
        },
        with: { user: { columns: { handle: true, name: true, image: true } } },
      },
      payments: { orderBy: [asc(schema.paymentRecord.createdAt)] },
      deliveries: {
        orderBy: [asc(schema.delivery.createdAt)],
        columns: { id: true, note: true, licenseType: true, releasedAt: true, mediaIds: true },
      },
      messages: {
        // id เป็นตัวตัดสินรองเมื่อเวลาเท่ากัน — ไม่ได้บอกลำดับจริง (ดู `EVENT_AFTER`) แต่ทำให้ลำดับนิ่ง
        // ทุกครั้งที่โหลด ไม่สลับไปมาระหว่างรีเฟรช
        orderBy: [asc(schema.message.createdAt), asc(schema.message.id)],
        with: { sender: { columns: { name: true, image: true } } },
      },
    },
  })) ?? null;
}

/** รายการคำขอทั้งหมดของลูกค้าคนนี้ */
export async function listOrdersForClient(clientUserId: string) {
  return getDb().query.order.findMany({
    where: eq(schema.order.clientUserId, clientUserId),
    orderBy: [desc(schema.order.createdAt)],
    columns: {
      id: true,
      code: true,
      status: true,
      totalCents: true,
      currency: true,
      createdAt: true,
      dueAt: true,
    },
    with: {
      service: { columns: { title: true } },
      items: { where: eq(schema.orderItem.kind, "base"), limit: 1, columns: { label: true } },
      quotes: {
        where: and(isNull(schema.orderQuote.supersededAt), isNull(schema.orderQuote.acceptedAt)),
        columns: { id: true, totalCents: true }, limit: 1,
      },
      page: { columns: { displayName: true }, with: { user: { columns: { handle: true } } } },
    },
  });
}

/**
 * ออเดอร์ทั้งหมดบนบอร์ดของครีเอเตอร์
 *
 * ดึงครั้งเดียวแล้วให้ฝั่ง client แบ่งคอลัมน์เอง — บอร์ดมีไม่กี่สิบใบ
 * ยิงทีละคอลัมน์จะกลายเป็นห้า query ที่ตอบช้ากว่าเดิมโดยไม่ได้อะไรกลับมา
 *
 * เอาเฉพาะฟิลด์ที่การ์ดใช้จริง ไม่ดึงทั้งแถว — `tosSnapshot` อย่างเดียว
 * ก็หนักกว่าทุกฟิลด์ที่เหลือรวมกันแล้ว และบอร์ดไม่ได้ใช้
 */
export async function listOrdersForBoard(creatorUserId: string) {
  const db = getDb();

  const page = await db.query.creatorPage.findFirst({
    columns: { id: true },
    where: eq(schema.creatorPage.userId, creatorUserId),
  });
  if (!page) return [];

  const rows = await db.query.order.findMany({
    where: eq(schema.order.creatorPageId, page.id),
    orderBy: [desc(schema.order.priority), desc(schema.order.createdAt)],
    extras: (o) => ({
      staged: sql<boolean>`exists(select from order_quote mq where mq.order_id=${o.id}
        and mq.accepted_at is not null and left(mq.id,4)='mil_')`.as("has_milestones"),
    }),
    columns: {
      id: true,
      code: true,
      status: true,
      priority: true,
      currency: true,
      totalCents: true,
      amountPaidCents: true,
      depositCents: true,
      revisionsUsed: true,
      revisionsAllowed: true,
      dueAt: true,
      // ป้ายเลยกำหนดต้องรู้ว่ามัดจำเคยครบหรือยัง — ยังไม่ครบ = กำหนดส่งยังไม่เริ่มนับ (`dueState`)
      depositMetAt: true,
      createdAt: true,
      completedAt: true,
      // รุ่นของการ์ด — ส่งกลับมากับการลากให้ `transitionOrder` จับการ์ดค้าง (lib/orders/version.ts)
      updatedAt: true,
    },
    with: {
      // ชื่อที่แช่ไว้ตอนสั่ง — บรรทัด base คือชื่อเมนู ณ ตอนนั้น
      items: { where: eq(schema.orderItem.kind, "base"), limit: 1, columns: { label: true } },
      service: { columns: { title: true } },
      client: { columns: { name: true, image: true } },
      /**
       * มัดจำของใบที่ยังเปิดอยู่ — ป้ายกำหนดส่งของ `quoted` ต้องดูตัวนี้ ไม่ใช่มัดจำเมนูบนแถว
       * (เหตุผลที่ `withOpenQuoteDeposit`) เงื่อนไขเดียวกับ `getLiveQuote`
       * ออเดอร์ที่ตอบรับแล้วไม่มีใบเปิด (ใบถูกยอมรับ) จึงไม่ได้แถวเกินมา
       */
      quotes: {
        where: and(isNull(schema.orderQuote.supersededAt), isNull(schema.orderQuote.acceptedAt)),
        orderBy: [desc(schema.orderQuote.createdAt)],
        limit: 1,
        columns: { id: true, totalCents: true, depositCents: true },
      },
    },
  });
  // Only fetch proposed deadlines for shops with open MIL quotes. An ordinary
  // board must still load before the optional milestone migration is installed.
  const ids = rows.flatMap(o => o.status === "quoted" && o.quotes[0]?.id.startsWith("mil_") ? [o.quotes[0].id] : []);
  const agreement = schema.milestoneAgreement;
  const days = ids.length ? await db.select({
    id: agreement.id, day: sql<number>`(${agreement.stages}->-1->>'day')::int`,
  }).from(agreement).where(inArray(agreement.id, ids)) : [];
  const deadlines = new Map(days.map(({ id, day }) => [id, day]));
  return rows.map(o => ({ ...o, quotedDay: deadlines.get(o.quotes[0]?.id) }));
}

/** ออเดอร์ที่ผู้ใช้คนนี้เป็น "ครีเอเตอร์" — เห็นทุกอย่างรวมโน้ตส่วนตัว */
export async function getOrderForCreator(code: string, creatorUserId: string) {
  if (!isOrderCode(code)) return null;
  const db = getDb();

  const page = await db.query.creatorPage.findFirst({
    columns: { id: true },
    where: eq(schema.creatorPage.userId, creatorUserId),
  });
  if (!page) return null;

  return (
    (await db.query.order.findFirst({
      where: and(eq(schema.order.code, code), eq(schema.order.creatorPageId, page.id)),
      with: {
        items: { orderBy: [asc(schema.orderItem.sortOrder)] },
        answers: { orderBy: [asc(schema.orderAnswer.sortOrder)] },
        service: { columns: { slug: true, title: true, deliveryDays: true } },
        client: { columns: { name: true, image: true, email: true } },
      page: { columns: { promptpayId: true, bankAccountNumber: true, trueWalletPhone: true } },
        // เธรดกับ timeline อยู่ตารางเดียวกัน เรียงตามเวลาแล้วได้ทั้งสองอย่างพร้อมกัน
        messages: {
          // ตัวตัดสินรองเมื่อเวลาเท่ากัน — เหตุผลอยู่ที่ query ฝั่งลูกค้าข้างบน
          orderBy: [asc(schema.message.createdAt), asc(schema.message.id)],
          with: { sender: { columns: { name: true, image: true } } },
        },
        payments: { orderBy: [asc(schema.paymentRecord.createdAt)] },
        deliveries: {
          orderBy: [asc(schema.delivery.createdAt)],
          columns: { id: true, note: true, licenseType: true, releasedAt: true, mediaIds: true },
        },
      },
    })) ?? null
  );
}

/**
 * ใบเสนอราคาที่ยังเปิดอยู่ของออเดอร์นี้ — มีได้ใบเดียว (partial unique index บังคับไว้)
 *
 * ใบที่ถูกปิดหรือยอมรับไปแล้วไม่คืนมา เพราะหน้าจอมีหน้าที่แสดง "ข้อเสนอที่ยังกดได้"
 * ประวัติใบเก่าอ่านได้จาก timeline ซึ่งมี event ทุกครั้งที่ออกใบ
 */
export async function getLiveQuote(orderId: string) {
  const row = await getDb().query.orderQuote.findFirst({
    where: and(
      eq(schema.orderQuote.orderId, orderId),
      isNull(schema.orderQuote.supersededAt),
      isNull(schema.orderQuote.acceptedAt),
    ),
    orderBy: [desc(schema.orderQuote.createdAt)],
  });
  if (!row) return null;

  /**
   * เทียบเวลาหมดอายุที่นี่ ไม่ใช่ตอน render
   *
   * `Date.now()` ระหว่าง render เป็นฟังก์ชันที่ให้ผลไม่คงที่ — React ห้ามไว้
   * และคอมโพเนนต์ฝั่งลูกค้าก็เทียบเองไม่ได้ เพราะ HTML จากเซิร์ฟเวอร์กับจากเบราว์เซอร์
   * จะไม่ตรงกัน ตรงนี้เป็นแค่การอ่านข้อมูล ไม่ใช่ render จึงเป็นที่ที่ถูกต้อง
   *
   * ยังคืนใบที่หมดอายุมาด้วย ไม่ได้กรองทิ้ง — ลูกค้าควรเห็นว่ามีใบอยู่แต่หมดอายุแล้ว
   * ดีกว่าเปิดมาแล้วใบหายไปเฉย ๆ โดยไม่มีคำอธิบาย
   */
  return { ...row, expired: Boolean(row.expiresAt && row.expiresAt.getTime() <= Date.now()) };
}

/**
 * ใบเชิญทั้งหมดของครีเอเตอร์คนนี้ พร้อมฉบับที่เปิดอยู่และคำขอที่ค้าง
 *
 * ดึงอีเมลของคนที่กดรับมาด้วย — เป็นข้อมูลชิ้นเดียวที่บอกได้จริงว่าใครมากด
 * (ชื่อกับรูปผู้ใช้แก้เองได้ทั้งคู่) และเป็นเหตุผลทั้งหมดที่ขั้นยืนยันมีอยู่
 */
export async function listInvitesForCreator(creatorUserId: string) {
  const db = getDb();
  const page = await db.query.creatorPage.findFirst({
    columns: { id: true },
    where: eq(schema.creatorPage.userId, creatorUserId),
  });
  if (!page) return [];

  return db.query.orderInvite.findMany({
    where: eq(schema.orderInvite.creatorPageId, page.id),
    orderBy: [desc(schema.orderInvite.createdAt)],
    limit: 50,
    with: {
      service: { columns: { title: true, slug: true } },
      order: { columns: { code: true, status: true } },
      revisions: {
        where: and(
          isNull(schema.orderInviteRevision.supersededAt),
          isNull(schema.orderInviteRevision.acceptedAt),
        ),
        limit: 1,
      },
      claims: {
        where: and(
          isNull(schema.orderInviteClaim.rejectedAt),
          isNull(schema.orderInviteClaim.withdrawnAt),
        ),
        limit: 1,
        with: { user: { columns: { name: true, email: true, image: true } } },
      },
    },
  });
}

/**
 * ใบเชิญตามโทเคนในลิงก์ — สำหรับหน้าพรีวิวสาธารณะ
 *
 * ⚠️ คืน `email` ของใบมาด้วย **เพื่อให้ server component เทียบเท่านั้น**
 * ห้ามส่งต่อลงไปที่คอมโพเนนต์ฝั่ง client และห้ามแสดงบนหน้าจอไม่ว่ารูปแบบใด
 * แม้แต่แบบปิดบางส่วน — เจ้าตัวไม่จำเป็นต้องถูกบอกอีเมลของตัวเอง และการแสดงมัน
 * เปลี่ยนลิงก์ที่ถูกส่งต่อกันมาให้กลายเป็นเครื่องมือตรวจอีเมลของคนอื่น
 */
export async function getInviteByToken(token: string) {
  if (!isInviteToken(token)) return null;

  const row = await getDb().query.orderInvite.findFirst({
    where: eq(schema.orderInvite.token, token),
    columns: {
      email: true,
      expiresAt: true,
      revokedAt: true,
      confirmedAt: true,
    },
    with: {
      page: {
        columns: { displayName: true, suspendedAt: true, status: true, isPublished: true },
        with: {
          avatar: { columns: { url: true } },
          user: { columns: { handle: true, suspendedAt: true } },
        },
      },
      service: { columns: { title: true, isActive: true, deletedAt: true } },
      revisions: {
        columns: {
          id: true, lines: true, totalCents: true, depositCents: true, deliveryDays: true,
          revisionsIncluded: true, note: true, tosSnapshot: true,
        },
        where: and(
          isNull(schema.orderInviteRevision.supersededAt),
          isNull(schema.orderInviteRevision.acceptedAt),
        ),
        limit: 1,
      },
      claims: {
        where: and(
          isNull(schema.orderInviteClaim.rejectedAt),
          isNull(schema.orderInviteClaim.withdrawnAt),
        ),
        limit: 1,
        columns: { id: true, userId: true },
      },
    },
  });
  if (!row) return null;

  return {
    ...row,
    unavailable: !row.page.isPublished || Boolean(row.page.suspendedAt || row.page.user.suspendedAt)
      || !["open", "waitlist"].includes(row.page.status) || !row.service?.isActive || Boolean(row.service.deletedAt),
    expired: Boolean(row.expiresAt && row.expiresAt.getTime() <= Date.now()),
  };
}
