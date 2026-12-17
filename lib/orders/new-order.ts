import { eq, sql } from "drizzle-orm";
import { getDb, schema } from "@/lib/db";
import { isUniqueViolation, isNotNullViolation } from "@/lib/db/pg-error";
import { newId } from "@/lib/db/id";
import { admittedBuyerSql, lockCapacitySql } from "./capacity";
import { admittedListingSql, reserveSql, type Checkout } from "@/lib/listings/sql";
import { admittedAwardSql, awardConsentSql, reserveAwardSql, type Award } from "@/lib/auctions/settlement";
import { auctionCapacityReady } from "@/lib/auctions/store";
import type { Viewer } from "@/lib/notifications/outbox/access";
import { claimSql, isLostInvitation } from "@/lib/waitlist/sql";
import { waitlistReady } from "@/lib/waitlist/server";
import { generateOrderCode } from "./code";
import { assertTransition } from "./state-machine";
import { admittedShopSql, claimedAtSql, currentTotalSql, lockInviteSql, type Invitation, type MenuQuote } from "./intake-sql";
import { EVENT_AFTER, insertClockStartedEvent, startClockOnAcceptSet } from "./due-clock-sql";
import type { PriceLine } from "./pricing";
import type { OrderBrief } from "@/lib/briefs/server";
import { insertBriefSnapshotSql } from "@/lib/briefs/sql";
import { claimReferencesSql, lockBuyerSql } from "@/lib/references/sql";
import { outboxMode } from "@/lib/notifications/outbox/policy";
import { orderOutboxReady, wakeDelivery } from "@/lib/notifications/outbox/server";
import { notify } from "@/lib/notifications/create";
import { enqueueOrderSql, type Receipt } from "@/lib/notifications/outbox/sql";

/**
 * ออเดอร์ใหม่เกิดขึ้นได้ที่นี่ที่เดียว
 *
 * ⚠️ **ห้ามมีทางสร้างออเดอร์ทางที่สอง** — เดิมกฎทั้งหมดอยู่ในตัว `createOrder`
 * ซึ่งอ่านฟอร์มบรีฟด้วย พอมีทางที่สอง (ใบเชิญลูกค้า) จ่อจะเกิดขึ้น กฎทุกข้อจะต้องถูก
 * คัดลอกด้วยมือ แล้วสองชุดจะเพี้ยนออกจากกันแบบไม่มีใครรู้จนกว่าจะมีคนเจ็บ
 *
 * ตัวอย่างที่ไม่ใช่การเดา: ถ้าทางที่สองลืมเช็ค `suspendedAt` ออเดอร์ของร้านที่ถูกแบน
 * จะเดินไปถึงสถานะที่ `canPay()` เปิด แล้วขึ้น QR พร้อมเพย์ของคนที่เพิ่งถูกแบน
 * และถ้าลืมแช่ `tosSnapshot` การ์ดข้อตกลงจะหายไปทั้งใบเงียบ ๆ เพราะหน้าจอเช็ค
 * `length > 0` ก่อนวาด — ลูกค้าจะไม่มีทางรู้ว่าตกลงอะไรไว้
 *
 * ไฟล์นี้จึงถือสองอย่าง: **อะไรต้องจริงก่อน** (`assertCanAcceptNewOrder`)
 * และ **อะไรต้องถูกเขียน** (`insertNewOrder`)
 */

/** Preliminary gate only. Enrolled waitlist shops need a live seat at public submission. */
const ACCEPTING_STATUSES = new Set(["open", "waitlist"]);

export type NewOrderRefusal = "not_found" | "shop_closed" | "own_shop";

/**
 * ร้านนี้รับออเดอร์ใหม่จากคนนี้ได้ไหม
 *
 * ลำดับการเช็คสำคัญ: เรื่องที่ตอบว่า "ไม่มีอยู่" ต้องมาก่อนเรื่องที่เปิดเผยสถานะร้าน
 * คนที่ไม่ควรเห็นร้านนี้จะได้ไม่รู้ว่ามันมีอยู่จริงแต่ปิดอยู่
 */
export function assertCanAcceptNewOrder(input: {
  page: { isPublished: boolean; suspendedAt: Date | null; status: string };
  owner: { id: string };
  /**
   * ยังไม่รู้ว่าใครจะเป็นลูกค้าก็ปล่อยว่างได้ — ใช้ตอนครีเอเตอร์ออกใบเชิญ
   * ซึ่งยังไม่มีคนกดรับ การเช็ค "ร้านตัวเอง" จะถูกข้ามไปในกรณีนั้น
   * และต้องถูกเช็คอีกครั้งตอนรู้ตัวคนจริง ๆ (ตอนครีเอเตอร์กดยืนยันคำขอ)
   */
  clientUserId?: string;
}): { ok: true } | { ok: false; error: NewOrderRefusal } {
  const { page, owner, clientUserId } = input;

  // สั่งงานร้านตัวเองไม่ได้ — ทำให้สถิติและโควตาเพี้ยนโดยไม่มีประโยชน์อะไร
  if (clientUserId && owner.id === clientUserId) return { ok: false, error: "own_shop" };

  if (!page.isPublished) return { ok: false, error: "not_found" };

  // ร้านถูกผู้ดูแลระงับ = รับงานใหม่ไม่ได้ แต่ออเดอร์เดิมเดินต่อได้ตามปกติ
  // ตอบเหมือน "ร้านปิด" ไม่ใช่บอกว่าโดนระงับ — เรื่องระหว่างเรากับครีเอเตอร์
  if (page.suspendedAt) return { ok: false, error: "shop_closed" };
  if (!ACCEPTING_STATUSES.has(page.status)) return { ok: false, error: "shop_closed" };

  return { ok: true };
}

export type NewOrderAnswer = { key: string; label: string; value: string | string[] };

/**
 * เขียนออเดอร์ใหม่ลงฐานข้อมูล — ออเดอร์ รายการราคา คำตอบบรีฟ และ event แรกของ timeline
 *
 * ทุกอย่างอยู่ใน `db.batch()` ครั้งเดียว (neon-http ไม่มี interactive transaction)
 * ถ้าคำสั่งไหนพัง จะไม่มีออเดอร์ครึ่ง ๆ กลาง ๆ ค้างไว้
 */
export async function insertNewOrder(input: {
  page: { id: string; tos: string[]; currency: string };
  owner: { id: string };
  clientUserId: string;
  quote: {
    subtotalCents: number;
    addonsCents: number;
    totalCents: number;
    /**
     * มัดจำที่ต้องจ่ายก่อนเริ่มงาน — 0 = ไม่บังคับ
     *
     * ⚠️ ต้องรับมาที่นี่ ไม่ใช่ปล่อยให้คอลัมน์ default เป็น 0
     * `depositSatisfied()` เป็นจริงเสมอเมื่อค่านี้เป็น 0 ด่านมัดจำใน `transitionOrder`
     * จึงไม่เคยทำงาน — เป็นรูที่เพิ่งอุดไปตอนทำใบเสนอราคา ทางสร้างออเดอร์ทางใหม่
     * ที่ลืมส่งค่านี้จะเปิดรูเดิมขึ้นมาอีกครั้งแบบเงียบ ๆ
     */
    depositCents?: number;
    lines: PriceLine[];
  };
  answers?: NewOrderAnswer[];
  brief?: OrderBrief;
  referenceClaim?: { ids: string[]; sessionId: string };
  isPublicInQueue: boolean;
} & (
  | { sessionId: string; award?: never; listing?: never; invite: Invitation; waitlist?: never; service: Pick<MenuQuote, "id" | "deliveryDays" | "revisionsIncluded"> }
  | { sessionId: string; award?: never; listing?: never; invite?: never; waitlist?: string; service: MenuQuote }
  | { sessionId: string; award?: never; listing: Checkout & { deliveryDays: number }; invite?: never; waitlist?: never; service: null;
      isPublicInQueue: false; referenceClaim?: never; brief?: never }
  | { award: Award; viewer?: Viewer; listing?: never; invite?: never; waitlist?: never; service: null;
      isPublicInQueue: false; referenceClaim?: never; brief?: never }
)): Promise<
  { ok: true; orderId: string; code: string; notice?: Receipt } | { ok: false; error: "creator_full" | "invalid" | "shop_closed" | "seat_lost" | "changed" }
> {
  const db = getDb();
  const { page, service, quote, invite, listing, award } = input;
  const booking = listing ?? award;
  if (booking) assertTransition("requested", "accepted", "system");
  if (award && (award.buyer !== input.clientUserId || award.page !== page.id || award.owner !== input.owner.id
    || award.price !== quote.totalCents || award.price !== quote.depositCents || award.currency !== page.currency
    || award.invited !== !!input.viewer)) return { ok: false, error: "invalid" };
  const answers = input.answers ?? [];

  const orderId = newId("ord");
  const mode = outboxMode();
  // A private quote invitation has its own recipient. A waitlist claim is a normal
  // public brief, with the additional requirement that the matching seat is consumed.
  const [withOutbox, withHolds, withAuctions] = await Promise.all([
    invite ? null : orderOutboxReady(page.id), waitlistReady(), award ? true : auctionCapacityReady(),
  ]);
  if (input.waitlist && (!withHolds || !withOutbox || !mode)) return { ok: false, error: "seat_lost" };
  const now = new Date();
  // Auction orders can wait behind a closing worker. Start both clocks at the
  // guarded INSERT, not when the application first read the winning bid.
  const createdAt = award ? sql`statement_timestamp()` : now;
  const dueAt = award ? sql`statement_timestamp()+make_interval(hours=>${award.delivery_days * 24})`
    : new Date(now.getTime() + (listing ?? service).deliveryDays * 86_400_000);
  const firstEventAt = award ? sql`(select created_at from "order" where id=${orderId})` : now;

  const values = {
    id: orderId,
    creatorPageId: award ? admittedAwardSql(award, input.viewer) : listing ? admittedListingSql({ userId: input.clientUserId, sessionId: input.sessionId },
      listing, page.id, input.owner.id) : admittedShopSql({
      pageId: page.id, serviceId: service.id, ownerId: input.owner.id, buyerId: input.clientUserId,
      sessionId: input.sessionId, ...(invite ? { invite } : { currency: page.currency, waitlist: input.waitlist }),
    }),
    // The award converts the capacity already held by this exact unresolved round.
    clientUserId: award ? award.buyer : admittedBuyerSql(page.id, input.clientUserId, withHolds, input.waitlist, undefined, withAuctions),
    serviceId: service?.id ?? null,
    status: booking ? "accepted" : "requested",
    currency: page.currency,
    subtotalCents: quote.subtotalCents,
    addonsCents: quote.addonsCents,
    totalCents: invite || listing || award ? quote.totalCents : currentTotalSql(input.service, page.tos, quote.totalCents),
    depositCents: quote.depositCents ?? 0,
    revisionsAllowed: service?.revisionsIncluded ?? 0,
    // แช่ TOS ฉบับที่ลูกค้าเห็นตอนกดยอมรับ — ครีเอเตอร์แก้ทีหลังไม่ย้อนหลังมาที่ออเดอร์นี้
    tosSnapshot: page.tos,
    acceptedTosAt: award ? awardConsentSql(award) : invite ? claimedAtSql(invite) : now,
    dueAt,
    isPublicInQueue: input.isPublicInQueue,
    createdAt,
    updatedAt: createdAt,
  };

  // โอกาส code ชนต่ำมาก (30^8) แต่ไม่ใช่ศูนย์ — ชนแล้วลองใหม่อีกครั้งหนึ่ง
  for (let attempt = 0; attempt < 2; attempt++) {
    const code = generateOrderCode();

    const insertOrder = db.insert(schema.order).values({ ...values, code });
    const insertItems = db.insert(schema.orderItem).values(
      quote.lines.map((line, i) => ({
        id: newId("oitm"),
        orderId,
        /**
         * บรรทัดตัวคูณต้องแช่อัตราไว้ในข้อความด้วย
         *
         * `label` คือ "ข้อความที่ลูกค้าเห็นตอนสั่ง" ซึ่งบนหน้าจอคือ "ใช้เชิงพาณิชย์ (×2)"
         * ถ้าเก็บแค่ชื่อกับจำนวนเงิน ใบเสร็จจะอธิบายไม่ได้ว่าเงินก้อนนี้มาจากไหน
         * และย้อนกลับไปดูจากเมนูปัจจุบันก็ไม่ได้ เพราะครีเอเตอร์แก้อัตราทีหลังได้
         */
        label: line.multiplierBp ? `${line.label} (×${line.multiplierBp / 10_000})` : line.label,
        kind: line.kind,
        unitPriceCents: line.unitPriceCents,
        quantity: line.quantity,
        sourceId: line.sourceId,
        sortOrder: i,
      })),
    );
    const insertEvent = db.insert(schema.message).values({
      id: newId("msg"),
      orderId,
      senderUserId: invite ? input.owner.id : input.clientUserId,
      isSystemEvent: true,
      eventType: invite ? "invite_confirmed" : "order_created",
      eventData: award ? { actor: "system", source: "auction" } : listing ? { actor: "client", source: "listing" } : undefined,
      createdAt: firstEventAt,
    });

    try {
      const brief = input.brief;
      const snapshot = brief?.snapshot ? [db.execute(insertBriefSnapshotSql(orderId, brief.snapshot.guard, brief.snapshot.publishedId, brief.shown))] : [];
      const insertAnswers = answers.length ? [db.insert(schema.orderAnswer).values(
          answers.map((a, i) => ({
            id: newId("oans"),
            orderId,
            fieldKey: a.key,
            fieldLabel: a.label,
            value: a.value,
            sortOrder: i,
          })),
        )] : [];
      const claim = input.referenceClaim;
      const references = claim && service ? [db.execute(lockBuyerSql(input.clientUserId)),
        db.execute(claimReferencesSql(orderId, service.id, claim.ids, {userId:input.clientUserId, sessionId:claim.sessionId}))] : [];
      const seat = input.waitlist && mode ? [db.execute(claimSql(orderId, input.waitlist, mode))] : [];
      // A fixed offer or a winning bid pre-authorizes acceptance at its exact price.
      // The full amount is due before work; the normal deposit clock starts on verification.
      const sale = listing || award ? [
        db.execute(award ? reserveAwardSql(orderId, award, mode) : reserveSql(orderId, input.clientUserId, listing)),
        db.insert(schema.message).values({ id: newId("msg"), orderId, isSystemEvent: true,
          eventType: "status_changed", eventData: { from: "requested", to: "accepted", actor: "system" },
          createdAt: award ? sql`${firstEventAt} + ${EVENT_AFTER}` : new Date(now.getTime() + 1) }),
      ] : [];
      const details = [...seat, insertItems, ...snapshot, ...references, ...insertAnswers, insertEvent, ...sale] as const;
      const lock = db.execute(lockCapacitySql(page.id));
      if (withOutbox) {
        // A stale form or lost attachment later in this batch rolls back every channel too.
        const [, , result] = await db.batch([
          lock, insertOrder, db.execute<Receipt>(enqueueOrderSql(orderId, mode, withOutbox)), ...details,
        ]);
        return { ok: true, orderId, code, notice: result.rows[0] };
      }
      if (invite) {
        // Confirming a claim is also acceptance. Never consume the invitation without
        // the matching order, frozen terms, deposit clock and timeline, or vice versa.
        await db.batch([
          lock, db.execute(lockInviteSql(invite.id)),
          insertOrder, ...details,
          db.update(schema.order)
            .set({ status: "accepted", updatedAt: now, ...startClockOnAcceptSet(now) })
            .where(eq(schema.order.id, orderId)),
          insertClockStartedEvent(orderId, now),
          db.update(schema.orderInviteRevision).set({ acceptedAt: now }).where(eq(schema.orderInviteRevision.id, invite.revisionId)),
          db.update(schema.orderInvite).set({ confirmedAt: now, orderId }).where(eq(schema.orderInvite.id, invite.id)),
        ]);
      } else {
        await db.batch([lock, insertOrder, ...details]);
      }
      return { ok: true, orderId, code };
    } catch (err) {
      if (booking && (isNotNullViolation(err, "listing_reservation", "slot") ||
        ["listing_live_slot", "listing_live_client", "listing_retry"].some(name => isUniqueViolation(err, name)))) {
        return { ok: false, error: "seat_lost" };
      }
      if (isLostInvitation(err)) return { ok: false, error: "seat_lost" };
      if (isNotNullViolation(err, "order", "total_cents")) return { ok: false, error: "changed" };
      if (isNotNullViolation(err, "order", "client_user_id")) return { ok: false, error: "creator_full" };
      if (isNotNullViolation(err, "order", "creator_page_id")) return { ok: false, error: "shop_closed" };
      if (attempt === 0 && isUniqueViolation(err, "order_code_unique")) continue;
      throw err;
    }
  }

  return { ok: false, error: "invalid" };
}

/** Only called for a newly committed order. Retries must return the original code directly. */
export async function notifyNewOrder(created: { orderId: string; code: string; notice?: Receipt },
  owner: string, buyer: string, title: string, source?: "listing") {
  if (created.notice?.managed) {
    if (created.notice.queued) wakeDelivery(created.notice.queued);
    if (created.notice.discord) wakeDelivery(created.notice.discord);
    for (const id of created.notice.push ?? []) wakeDelivery(id);
  } else {
    await notify({ userId: owner, actorUserId: buyer, type: "order_created",
      data: { code: created.code, service: title, ...(source && { source }) }, url: `/orders/${created.code}`,
      entityType: "order", entityId: created.orderId });
  }
}
