"use server";

import { and, eq, gt, sql } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getDb, schema } from "@/lib/db";
import { newId } from "@/lib/db/id";
import { requireAdmin } from "@/lib/auth-guard";
import { wholeOrderDelivery } from "@/lib/milestones/access";

/**
 * อำนาจของผู้ดูแลแพลตฟอร์ม
 *
 * ⚠️ ทุกฟังก์ชันเรียก `requireAdmin()` เอง ไม่พึ่ง layout —
 * Server Action ไม่ใช่ route ตัว layout จึงไม่ได้รันให้ ใครยิงตรงมาก็ถึงที่นี่เลย
 *
 * ⚠️ ทุกการกระทำเขียน `admin_action` คู่กันเสมอใน `db.batch()` เดียว
 * (neon-http ไม่มี interactive transaction — batch คือทางเดียวที่ทั้งคู่ลงพร้อมกัน)
 * การลงโทษที่ไม่มีบันทึกว่าใครทำเพราะอะไร คือสิ่งที่ย้อนกลับไปหาคำตอบไม่ได้
 */

const Target = z.object({
  id: z.string().min(1).max(64),
  // บังคับให้พิมพ์เหตุผล — ปุ่มที่กดได้โดยไม่ต้องอธิบายคือปุ่มที่จะถูกกดพร่ำเพรื่อ
  reason: z.string().trim().min(3).max(500),
});

export type AdminResult =
  | { ok: true }
  | { ok: false; error: "invalid" | "not_found" | "has_unreleased_paid_work" };

/* ── ระงับร้าน ────────────────────────────────────────────────────────── */

/**
 * ระงับร้าน = หยุดรับงานใหม่และหายจากหน้าค้นหา
 *
 * **ไม่แตะ `isPublished` และ `status`** ทั้งสองเป็นค่าที่ครีเอเตอร์ตั้งเอง
 * ถ้าเราไปพลิก เขาพลิกกลับได้ทันที และค่าที่เขาตั้งไว้เดิมก็หายไปเลย
 *
 * ออเดอร์แบบเดิมยังเดินต่อได้ ส่วนงานหลายงวดหยุดทำรายการและออกลิงก์ใหม่ระหว่างระงับ
 */
export async function suspendShop(input: z.input<typeof Target>): Promise<AdminResult> {
  const { user: admin } = await requireAdmin();
  const parsed = Target.safeParse(input);
  if (!parsed.success) return { ok: false, error: "invalid" };
  const { id, reason } = parsed.data;

  const db = getDb();
  const page = await db.query.creatorPage.findFirst({
    columns: { id: true },
    where: eq(schema.creatorPage.id, id),
  });
  if (!page) return { ok: false, error: "not_found" };

  await db.batch([
    db
      .update(schema.creatorPage)
      .set({ suspendedAt: new Date(), suspendedBy: admin.id, suspensionReason: reason })
      .where(eq(schema.creatorPage.id, id)),
    db.insert(schema.adminAction).values({
      id: newId("adm"),
      adminUserId: admin.id,
      action: "suspend_shop",
      targetType: "shop",
      targetId: id,
      reason,
    }),
  ]);

  revalidatePath("/admin");
  return { ok: true };
}

export async function unsuspendShop(input: z.input<typeof Target>): Promise<AdminResult> {
  const { user: admin } = await requireAdmin();
  const parsed = Target.safeParse(input);
  if (!parsed.success) return { ok: false, error: "invalid" };
  const { id, reason } = parsed.data;

  const db = getDb();
  await db.batch([
    db
      .update(schema.creatorPage)
      .set({ suspendedAt: null, suspendedBy: null, suspensionReason: "" })
      .where(eq(schema.creatorPage.id, id)),
    db.insert(schema.adminAction).values({
      id: newId("adm"),
      adminUserId: admin.id,
      action: "unsuspend_shop",
      targetType: "shop",
      targetId: id,
      reason,
    }),
  ]);

  revalidatePath("/admin");
  return { ok: true };
}

/* ── ระงับบัญชี: หนักกว่า และมีของที่ต้องกันไว้ก่อน ──────────────────── */

/**
 * งานที่ลูกค้าจ่ายแล้วบางส่วนหรือทั้งหมด แต่ยังไม่ได้รับไฟล์ส่งมอบทั้งงาน
 *
 * ⚠️ **นี่คือเหตุผลที่การระงับบัญชีต้องมีด่าน** แพลตฟอร์มไม่ได้ถือเงินไว้เลย —
 * ลูกค้าโอนพร้อมเพย์เข้าบัญชีครีเอเตอร์ตรง ๆ ไปแล้ว
 * ทั้งการส่งมอบปกติและการปล่อยไฟล์รายงวดต้องใช้บัญชีครีเอเตอร์เจ้าของออเดอร์
 *
 * ระงับบัญชีตอนที่ยังมีงานแบบนี้ค้างอยู่ = ลูกค้าเสียเงินฟรีโดยไม่มีทางได้อะไรคืน
 * และไม่มีปุ่มไหนในระบบที่จะปล่อยไฟล์แทนเขาได้
 */
async function paidButUndelivered(userId: string): Promise<number> {
  const db = getDb();
  /**
   * ต้องดูว่าเคยปล่อยไฟล์ทั้งงานหรือยัง ไฟล์งวดย่อยไม่ใช่หลักฐานว่าส่งต้นฉบับแล้ว
   *
   * ออเดอร์หนึ่งใบมี `delivery` ได้หลายแถว — trigger ในฐานข้อมูลบอกให้สร้างแถวใหม่
   * แทนการแก้แถวที่ปล่อยไปแล้ว รอบแก้งานจึงเพิ่มแถวเสมอ
   * ถ้า leftJoin แล้วกรอง `released_at is null` ออเดอร์ที่ส่งงานไปแล้วและกำลังแก้อยู่
   * จะถูกนับว่า "ลูกค้ายังไม่ได้ไฟล์" ทั้งที่ได้ไปแล้ว — บล็อกเกินความจำเป็น
   */
  const [row] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(schema.order)
    .innerJoin(schema.creatorPage, eq(schema.creatorPage.id, schema.order.creatorPageId))
    .where(
      and(
        eq(schema.creatorPage.userId, userId),
        gt(schema.order.totalCents, 0),
        /**
         * ⚠️ **จ่ายมาบ้างแล้วก็นับ** ไม่ใช่เฉพาะจ่ายครบ
         *
         * เดิมเทียบ `amountPaidCents >= totalCents` ออเดอร์ที่ลูกค้าโอนมัดจำไปแล้ว
         * จึงผ่านด่านนี้ไปได้ พอแบนเสร็จลูกค้าเสียมัดจำฟรี — แพลตฟอร์มไม่ได้ถือเงิน
         * และไม่มีปุ่มไหนคืนให้ได้ เงินก้อนแรกคือจุดที่ความเสียหายเริ่ม ไม่ใช่ก้อนสุดท้าย
         */
        gt(schema.order.amountPaidCents, 0),
        sql`not exists (
          select 1 from ${schema.delivery} d
          where d.order_id = ${schema.order.id} and d.released_at is not null
            and ${wholeOrderDelivery}
        )`,
      ),
    );
  return row?.n ?? 0;
}

export async function suspendUser(input: z.input<typeof Target>): Promise<AdminResult> {
  const { user: admin } = await requireAdmin();
  const parsed = Target.safeParse(input);
  if (!parsed.success) return { ok: false, error: "invalid" };
  const { id, reason } = parsed.data;

  const db = getDb();
  const target = await db.query.user.findFirst({
    columns: { id: true },
    where: eq(schema.user.id, id),
  });
  if (!target) return { ok: false, error: "not_found" };

  // ปฏิเสธไปเลยแทนที่จะเตือน — คนกดไม่มีทางรู้ว่ามีลูกค้าค้างอยู่ถ้าเราไม่บอก
  // การระงับร้านต่างจากพักกลุ่มทดลอง งานหลายงวดจะหยุดทำรายการด้วย
  if ((await paidButUndelivered(id)) > 0) {
    return { ok: false, error: "has_unreleased_paid_work" };
  }

  await db.batch([
    db
      .update(schema.user)
      .set({ suspendedAt: new Date(), suspensionReason: reason, updatedAt: new Date() })
      .where(eq(schema.user.id, id)),
    /**
     * ลบ session ทิ้งด้วย — hook ที่ lib/auth.ts บล็อกแค่ "การสร้าง session ใหม่"
     * คนที่เปิดค้างอยู่จะใช้ต่อได้อีกถึง 30 วันถ้าไม่ลบตรงนี้
     */
    db.delete(schema.session).where(eq(schema.session.userId, id)),
    db.insert(schema.adminAction).values({
      id: newId("adm"),
      adminUserId: admin.id,
      action: "suspend_user",
      targetType: "user",
      targetId: id,
      reason,
    }),
  ]);

  revalidatePath("/admin");
  return { ok: true };
}

export async function unsuspendUser(input: z.input<typeof Target>): Promise<AdminResult> {
  const { user: admin } = await requireAdmin();
  const parsed = Target.safeParse(input);
  if (!parsed.success) return { ok: false, error: "invalid" };
  const { id, reason } = parsed.data;

  const db = getDb();
  await db.batch([
    db
      .update(schema.user)
      .set({ suspendedAt: null, suspensionReason: "", updatedAt: new Date() })
      .where(eq(schema.user.id, id)),
    db.insert(schema.adminAction).values({
      id: newId("adm"),
      adminUserId: admin.id,
      action: "unsuspend_user",
      targetType: "user",
      targetId: id,
      reason,
    }),
  ]);

  revalidatePath("/admin");
  return { ok: true };
}
