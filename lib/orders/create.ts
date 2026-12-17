"use server";

import { and, count, eq, inArray, isNull } from "drizzle-orm";
import { z } from "zod";
import { getDb, schema } from "@/lib/db";
import { getSession } from "@/lib/auth-guard";
import { ACTIVE_STATUSES } from "@/lib/types";
import { LIMITS, rateLimit } from "@/lib/rate-limit";
import { depositFor, quoteOrder } from "./pricing";
import { assertCanAcceptNewOrder, insertNewOrder } from "./new-order";
import { notify } from "@/lib/notifications/create";
import { wakeDelivery } from "@/lib/notifications/outbox/server";
import { checkSubmission, LEGACY_VERSION, WireAnswers, type FieldIssue, type PublicBrief } from "@/lib/briefs/form";
import { readOrderBrief } from "@/lib/briefs/server";
import { isStaleBriefSnapshot } from "@/lib/briefs/sql";
import { getDictionary } from "@/lib/i18n/dictionaries";
import { getLocale } from "@/lib/i18n/server";
import { LOCALES } from "@/lib/i18n/config";
import { ReferenceIds } from "@/lib/references/rules";
import { referenceStoreReady } from "@/lib/references/server";
import { isReferenceConflict, previouslySentSql } from "@/lib/references/sql";
import { claimedOrderSql } from "@/lib/waitlist/sql";
import { waitlistReady } from "@/lib/waitlist/server";

/**
 * สร้างออเดอร์จากฟอร์มบรีฟ
 *
 * ทุกอย่างที่ client ส่งมาถือว่าไม่น่าเชื่อถือ — รับแค่ **id ของสิ่งที่เลือก**
 * ไม่รับราคา ไม่รับยอดรวม ไม่รับชื่อเมนู ราคาคำนวณใหม่จากเมนูใน DB เสมอ
 * (ถ้ารับยอดรวมจาก client ใครก็สั่งงานราคา 0 บาทได้)
 */

const CreateOrderSchema = z.object({
  handle: z.string().min(1).max(40),
  slug: z.string().min(1).max(120),
  tierId: z.string().max(60).nullable(),
  options: z
    .array(z.object({ optionId: z.string().max(60), quantity: z.number().int().min(0).max(99) }))
    .max(30),
  answers: WireAnswers,
  referenceIds: ReferenceIds.optional(),
  waitlist: z.string().regex(/^win_[0-9A-HJKMNP-TV-Z]{22}$/).optional(),
  // Old clients can only submit the original four fields; this never selects a stored version by client ID.
  formVersionId: z.string().min(1).max(64).default(LEGACY_VERSION),
  // Another tab may change the language cookie. Freeze labels in the language of the displayed form.
  briefLocale: z.enum(LOCALES).optional(),
  acceptTos: z.literal(true),
  expectedTerms: z.string().max(4000).optional(),
  isPublicInQueue: z.boolean(),
  /**
   * ยอดรวมกับมัดจำที่ลูกค้า **เห็นบนฟอร์ม** ตอนกดส่ง — ใช้เทียบอย่างเดียว ไม่เคยใช้คิดเงิน
   *
   * ⚠️ ราคาจริงยังคิดใหม่จากเมนูใน DB เสมอ (ด้านล่าง) แต่ถ้าครีเอเตอร์แก้เมนูระหว่างที่ลูกค้า
   * เปิดฟอร์มค้างไว้ ออเดอร์จะถูกบันทึกด้วยราคา/มัดจำที่ลูกค้าไม่เคยเห็น แล้วลูกค้ามารู้ตอนจ่าย
   * ส่งสองค่านี้มาแล้วไม่ตรงกับที่คิดได้ = ตอบ `changed` ให้หน้าจอรีเฟรชราคาใหม่ก่อนส่งอีกครั้ง
   * ส่งเลขปลอมมาก็ได้แค่ส่งคำขอไม่ผ่าน ราคาที่บันทึกไม่มีทางมาจากค่านี้
   */
  expectedTotalCents: z.number().int().min(0).max(1_000_000_000),
  expectedCurrency: z.string().regex(/^[A-Z]{3}$/).optional(),
  expectedDepositCents: z.number().int().min(0).max(1_000_000_000),
});

export type CreateOrderInput = z.infer<typeof CreateOrderSchema>;

export type CreateOrderResult =
  | { ok: true; code: string }
  | { ok: false; error: "brief_changed"; brief: PublicBrief }
  | { ok: false; error: "brief_invalid"; issues: Record<string, FieldIssue> }
  | { ok: false; error: "references_sent"; code: string }
  | {
      ok: false;
      error:
        | "unauthenticated"
        | "invalid"
        | "not_found"
        | "shop_closed"
        | "own_shop"
        | "creator_full"
        | "seat_lost"
        | "rate_limited"
        | "references_changed"
        /** ราคาหรือมัดจำบนเมนูเปลี่ยนไปจากที่ลูกค้าเห็นบนฟอร์ม — ไม่ได้สร้างออเดอร์ */
        | "changed";
      retryAfterSeconds?: number;
    };

export async function createOrder(input: CreateOrderInput): Promise<CreateOrderResult> {
  const session = await getSession();
  // ไม่ redirect เพราะฟอร์มกรอกไว้แล้ว — ให้ client เก็บร่างก่อนแล้วค่อยพาไปล็อกอิน
  if (!session) return { ok: false, error: "unauthenticated" };

  const parsed = CreateOrderSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: "invalid" };
  const v = parsed.data;

  const gate = await rateLimit(
    `order:${session.user.id}`,
    LIMITS.createOrder.limit,
    LIMITS.createOrder.windowSeconds,
  );
  if (!gate.ok) {
    return { ok: false, error: "rate_limited", retryAfterSeconds: gate.retryAfterSeconds };
  }

  const db = getDb();

  const owner = await db.query.user.findFirst({
    columns: { id: true },
    where: and(eq(schema.user.handle, v.handle.toLowerCase()), isNull(schema.user.suspendedAt)),
  });
  if (!owner) return { ok: false, error: "not_found" };

  const page = await db.query.creatorPage.findFirst({
    where: eq(schema.creatorPage.userId, owner.id),
    with: {
      services: {
        where: and(eq(schema.service.isActive, true), isNull(schema.service.deletedAt)),
        with: { tiers: true, options: true },
      },
    },
  });
  if (!page) return { ok: false, error: "not_found" };
  const service = page.services.find((s) => s.slug === v.slug);
  if (!service) return { ok: false, error: "not_found" };

  // A successful retry must not depend on the current menu price, terms or brief.
  const recover = async (id: string) => {
    if (!await waitlistReady()) return null;
    const [prior] = (await db.execute<{ code: string }>(claimedOrderSql(
      { userId: session.user.id, sessionId: session.session.id }, service.id, id,
    ))).rows;
    return prior?.code;
  };
  if (v.waitlist) {
    const code = await recover(v.waitlist);
    if (code) return { ok: true, code };
  }

  /**
   * ด่านทั้งหมดอยู่ในโมดูลเดียว — ห้ามเขียนซ้ำที่นี่
   * ทางสร้างออเดอร์ทางอื่นที่จะมีทีหลัง (ใบเชิญลูกค้า) ต้องเรียกตัวเดียวกันนี้
   */
  const gateResult = assertCanAcceptNewOrder({
    page,
    owner,
    clientUserId: session.user.id,
  });
  if (!gateResult.ok) return { ok: false, error: gateResult.error };

  // ── ราคา: คำนวณใหม่ทั้งหมดจากข้อมูลใน DB ──
  const quote = quoteOrder(
    {
      basePriceCents: service.basePriceCents,
      title: service.title,
      tiers: service.tiers,
      options: service.options,
    },
    { tierId: v.tierId, options: v.options },
  );

  /**
   * เมนูราคา ฿0 สั่งไม่ได้ — ทางที่ครีเอเตอร์ตั้งราคาเองกันข้อนี้ไว้แล้วทั้งสองทาง
   * (`quoteFromLines` → "empty") ทางเมนูเป็นทางเดียวที่ยังหลุด
   * ออเดอร์ ฿0 ที่ถูกตอบรับแล้วจะติดตายถาวร — ส่งมอบไม่ได้ ตั้งราคาใหม่ก็ไม่ได้
   */
  if (quote.totalCents <= 0) return { ok: false, error: "not_found" };

  /**
   * มัดจำคิดจากยอดที่คำนวณใหม่ข้างบน ด้วยเปอร์เซ็นต์ของเมนูใน DB — ไม่รับจาก client
   *
   * เดิมทางเมนูไม่ส่งค่านี้เลย ออเดอร์จากหน้าร้านจึงมีมัดจำ 0 ทุกใบ
   * ด่าน `depositSatisfied()` เลยเปิดให้เริ่มงานได้ทันทีโดยไม่มีเงินเข้าสักบาท
   * ทั้งที่ข้อตกลงร้านเขียนว่า "มัดจำก่อนเริ่มงาน"
   *
   * ⚠️ ต้องเป็น `depositFor()` ตัวเดียวกับที่ฟอร์มสั่งงานใช้โชว์ (`depositSummary`)
   * ตัวเลขที่ลูกค้าเห็นก่อนกดส่งต้องเท่ากับที่ออเดอร์เรียกเก็บจริงเสมอ
   */
  const depositCents = depositFor(quote.totalCents, service.depositPercent);

  // ลูกค้าเห็นคนละตัวเลขกับที่จะบันทึก = ไม่สร้างออเดอร์ ให้กลับไปดูราคาใหม่ก่อน (ดู `expectedTotalCents`)
  if (page.currency !== (v.expectedCurrency ?? "THB") ||
      quote.totalCents !== v.expectedTotalCents || depositCents !== v.expectedDepositCents ||
      (v.expectedTerms !== undefined && v.expectedTerms !== page.tos.join("\n"))) {
    return { ok: false, error: "changed" };
  }

  const t = getDictionary(v.briefLocale ?? await getLocale());
  const loadBrief = () => readOrderBrief(owner.id, page.id, service.id, t);
  const brief = await loadBrief();
  const checked = checkSubmission(brief.shown, v.formVersionId, v.answers);
  if (!checked.ok) return checked;
  const refs = v.referenceIds ?? [];
  if (refs.length && !await referenceStoreReady()) return { ok:false, error:"references_changed" };
  const created = await insertNewOrder({
    page,
    owner,
    service,
    clientUserId: session.user.id,
    sessionId: session.session.id,
    waitlist: v.waitlist,
    quote: { ...quote, depositCents },
    brief, answers: checked.rows,
    referenceClaim: refs.length ? { ids:refs, sessionId:session.session.id } : undefined,
    isPublicInQueue: v.isPublicInQueue,
  }).catch(async (err: unknown) => {
    if (refs.length && isReferenceConflict(err)) {
      const [sent] = (await db.execute<{code:string}>(previouslySentSql(service.id,refs,{userId:session.user.id,sessionId:session.session.id}))).rows;
      return sent ? {ok:false,error:"references_sent",code:sent.code} as const : {ok:false,error:"references_changed"} as const;
    }
    if (!isStaleBriefSnapshot(err)) throw err;
    return { ok: false, error: "brief_changed", brief: (await loadBrief()).shown } as const;
  });
  if (!created.ok) {
    // A double click or lost response can only recover this buyer's original order.
    if (v.waitlist) {
      const code = await recover(v.waitlist);
      if (code) return { ok: true, code };
    }
    return created;
  }

  // The transaction chooses the only sender. A muted or paused channel is still managed.
  if (created.notice?.managed) {
    if (created.notice.queued) wakeDelivery(created.notice.queued);
    if (created.notice.discord) wakeDelivery(created.notice.discord);
    for (const id of created.notice.push ?? []) wakeDelivery(id);
  } else {
    await notify({
      userId: owner.id,
      actorUserId: session.user.id,
      type: "order_created",
      data: { code: created.code, service: service.title },
      url: `/orders/${created.code}`,
      entityType: "order",
      entityId: created.orderId,
    });
  }

  return { ok: true, code: created.code };
}

/** ผู้ใช้คนนี้กำลังรอครีเอเตอร์คนนี้อยู่กี่งาน — ใช้เตือนก่อนสั่งซ้ำ */
export async function countActiveOrdersWith(creatorPageId: string): Promise<number> {
  const session = await getSession();
  if (!session) return 0;
  const [{ n }] = await getDb()
    .select({ n: count() })
    .from(schema.order)
    .where(
      and(
        eq(schema.order.creatorPageId, creatorPageId),
        eq(schema.order.clientUserId, session.user.id),
        inArray(schema.order.status, [...ACTIVE_STATUSES]),
      ),
    );
  return n;
}
