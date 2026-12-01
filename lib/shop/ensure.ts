import { eq } from "drizzle-orm";
import { getDb, schema } from "@/lib/db";
import { newId } from "@/lib/db/id";

/**
 * รับประกันว่าผู้ใช้ที่มี handle แล้วต้องมีหน้าร้านเสมอ
 *
 * เรียกได้ทั้งตอน onboarding และตอนเปิดหน้า /shop — idempotent
 * ที่ต้องมีเพราะสองสถานการณ์:
 *   1. ผู้ใช้จาก Phase 0 ที่ตั้ง handle ไว้ก่อนตาราง creator_page จะมี
 *   2. onboarding ล้มกลางคัน (ตั้ง handle สำเร็จแต่สร้างร้านไม่ทัน)
 * ถ้าไม่มีตัวนี้ ทั้งสองเคสจะเจอ 404 ตายตัวที่ /shop โดยแก้เองไม่ได้
 *
 * ⚠️ **สร้างร้านเปล่า ไม่ใส่เนื้อหาอะไรให้เลย** — ทั้งเมนู คำโปรย และข้อตกลง
 * เดิมยัดเมนูตัวอย่าง 3 รายการให้ทุกคน ผลคือครีเอเตอร์ใหม่เปิดเข้ามาแล้วเจอ
 * "ภาพครึ่งตัว/ภาพเต็มตัว/ภาพจิบิ" พร้อมราคาที่ไม่ใช่ของตัวเอง แยกไม่ออกว่า
 * อันไหนของจริงอันไหนตัวอย่าง และถ้าเผลอกดเผยแพร่ก็รับงานตามราคาที่ไม่เคยตั้งเอง
 *
 * ข้อตกลงก็ตกอยู่ในกับดักเดียวกันและตามมาทีหลัง — "มัดจำ 50%" กับ
 * "ห้ามใช้เชิงพาณิชย์" ผูกพันจริงพอ ๆ กับราคา ต่างกันแค่ไม่ใช่ตัวเลข
 * ร่างตั้งต้นยังอยู่ที่ `starterTos` แต่ย้ายไปเป็นปุ่มให้กดใส่เองที่หน้า /shop
 * และมีข้อในเช็กลิสต์คอยเตือน จะได้อ่านก่อนที่มันจะกลายเป็นข้อตกลงของตัวเอง
 */
export async function ensureShop(userId: string, handle: string | null | undefined) {
  const db = getDb();

  const findPage = () => db.query.creatorPage.findFirst({
    columns: { id: true },
    where: eq(schema.creatorPage.userId, userId),
  });
  const existing = await findPage();
  if (existing) return existing.id;
  if (!handle) throw new Error("missing_handle");

  const [created] = await db.insert(schema.creatorPage).values({
    id: newId("page"),
    userId,
    displayName: handle,
    // ปล่อยว่างไว้ให้ครีเอเตอร์เขียนเอง — คำโปรยสำเร็จรูปจะไปโผล่บนหน้าร้านจริง
    // และทำให้เช็กลิสต์ติ๊กเองทั้งที่เจ้าของยังไม่ได้แตะ
    tagline: "",
    tos: [],
    /**
     * 0 = ไม่แสดงบรรทัด "เปิดรับ n ช่อง" บนหน้าร้าน (`openSlotsToShow`) จนกว่าครีเอเตอร์จะตั้งเอง
     *
     * ⚠️ ต้องใส่ตรงนี้ ห้ามพึ่ง default ของคอลัมน์ ซึ่งเป็น 5 — ร้านใหม่ทุกร้านเลยประกาศว่า
     * "เปิดรับ 5 ช่อง" ทั้งที่เจ้าของไม่เคยพิมพ์เลขนี้ ลูกค้าอ่านเป็นคำสัญญาว่ามีคิวว่าง
     * (ไม่แก้ default ของคอลัมน์เพราะเป็นการแก้ schema ที่ไม่ใช่แค่เพิ่ม — ร้านที่สร้างก่อนหน้านี้
     * และยังไม่เคยบันทึกยังมี 5 อยู่ ต้องให้เจ้าของแก้เองจากหน้าจัดการร้าน)
     */
    slotsTotal: 0,
    // Publishing a portfolio and opening for commissions are separate choices.
    status: "closed",
    // ยังไม่ publish จนกว่าครีเอเตอร์จะกดเอง — กันหน้าร้านเปล่า ๆ หลุดออกไป
    isPublished: false,
  }).onConflictDoNothing({ target: schema.creatorPage.userId }).returning({ id: schema.creatorPage.id });
  // Two workspace pages can open together on the first visit.
  const page = created ?? await findPage();
  if (!page) throw new Error("no_shop");
  return page.id;
}
