import { sql } from "drizzle-orm";
import { getDb, schema } from "@/lib/db";

/**
 * Rate limit บน Postgres — ไม่เพิ่ม Redis (docs/01 §สิ่งที่ตั้งใจไม่ใส่)
 *
 * ปริมาณ write ต่ำมาก เพราะเรียกเฉพาะตอน submit ฟอร์มที่สร้างของจริง
 * ไม่ได้เอาไปครอบทุก request — ถ้าทำแบบนั้นถึงจะคุ้มกับ Redis
 *
 * ทำเป็น fixed window ไม่ใช่ sliding window: แถวเดียวต่อ key, อัปเดตในคำสั่งเดียว,
 * ไม่มี race ระหว่างอ่านกับเขียน แลกกับความแม่นยำที่ขอบหน้าต่าง
 * ซึ่งไม่สำคัญเลยสำหรับงานกันสแปม
 */

export type RateLimitResult = {
  ok: boolean;
  /** One audit event per blocked window, even under concurrent requests. */
  firstBlocked: boolean;
  remaining: number;
  /** วินาทีที่ต้องรอจนกว่าหน้าต่างจะรีเซ็ต */
  retryAfterSeconds: number;
};

export async function rateLimit(
  key: string,
  limit: number,
  windowSeconds: number,
): Promise<RateLimitResult> {
  const db = getDb();

  /**
   * ทั้งหมดอยู่ในคำสั่งเดียว — อ่านแล้วค่อยเขียนจะมีช่องให้ยิงพร้อมกันทะลุลิมิต
   *
   * ON CONFLICT ตัดสินจาก window_start ที่มีอยู่:
   *   หน้าต่างหมดอายุแล้ว → เริ่มนับใหม่ที่ 1 พร้อมขยับ window_start
   *   ยังอยู่ในหน้าต่าง    → +1
   * `now()` ของ Postgres เป็นตัวตัดสินเวลา ไม่ใช่นาฬิกาของเครื่องที่รันโค้ด
   */
  const rows = await db.execute<{ count: number; window_start: Date }>(sql`
    insert into ${schema.rateLimit} (key, count, window_start)
    values (${key}, 1, now())
    on conflict (key) do update set
      count = case
        when ${schema.rateLimit.windowStart} < now() - make_interval(secs => ${windowSeconds})
        then 1
        else ${schema.rateLimit.count} + 1
      end,
      window_start = case
        when ${schema.rateLimit.windowStart} < now() - make_interval(secs => ${windowSeconds})
        then now()
        else ${schema.rateLimit.windowStart}
      end
    returning count, window_start
  `);

  const row = rows.rows?.[0] ?? (rows as unknown as { count: number; window_start: string }[])[0];
  const count = Number(row?.count ?? 1);
  const windowStart = new Date(row?.window_start ?? Date.now());
  const elapsed = (Date.now() - windowStart.getTime()) / 1000;

  return {
    ok: count <= limit,
    firstBlocked: count === limit + 1,
    remaining: Math.max(0, limit - count),
    retryAfterSeconds: Math.max(0, Math.ceil(windowSeconds - elapsed)),
  };
}

/** ลิมิตที่ใช้จริง — รวมไว้ที่เดียวจะได้เห็นภาพรวมและปรับพร้อมกันได้ */
export const LIMITS = {
  /** ส่งคำขอสั่งงาน: 5 ครั้งต่อชั่วโมงต่อผู้ใช้ */
  createOrder: { limit: 5, windowSeconds: 3600 },
  /** Owner-initiated tests only, independent of Discord's own limits. */
  discordTest: { limit: 5, windowSeconds: 600 },
  pushTest: { limit: 5, windowSeconds: 600 },
  pushSubscribe: { limit: 12, windowSeconds: 600 },
  waitlistJoin: { limit: 10, windowSeconds: 3600 },
  waitlistConfirm: { limit: 5, windowSeconds: 600 },
  waitlistRound: { limit: 20, windowSeconds: 3600 },
  listing: { limit: 60, windowSeconds: 3600 },
  auctionBid: { limit: 30, windowSeconds: 60 },
  auctionReport: { limit: 5, windowSeconds: 3600 },
  milestone: { limit: 60, windowSeconds: 600 },
  milestoneDownload: { limit: 120, windowSeconds: 60 },
  /**
   * ออกใบเสนอราคา: 20 ครั้งต่อชั่วโมง
   *
   * ทุก action ที่สร้างแถวใหม่มีตัวจำกัด ยกเว้นตัวนี้ตอนเขียนครั้งแรก —
   * ออกใบหนึ่งครั้งได้ทั้งแถวใบ แถว event ในเธรด และแจ้งเตือนหาลูกค้า
   * ทั้งสามอย่างไม่มีใครลบได้ และหน้าออเดอร์โหลดเธรดทั้งหมดโดยไม่แบ่งหน้า
   */
  issueQuote: { limit: 20, windowSeconds: 3600 },
  /** ออกใบเชิญลูกค้า: 20 ครั้งต่อชั่วโมง — ทุกใบส่งอีเมลของคนอื่นเข้าระบบ */
  createInvite: { limit: 20, windowSeconds: 3600 },
  /**
   * กดรับใบเชิญ: 5 ครั้งต่อชั่วโมงต่อผู้ใช้
   *
   * การกดรับส่งอีเมลหาครีเอเตอร์ และถอนแล้วกดรับใหม่ได้ (ใบไม่ถูกเผา) — ไม่มีเพดาน
   * ใครก็วนกดรับ/ถอนให้ระบบยิงอีเมลจากโดเมนเราได้ไม่จำกัด ซึ่งทำให้โดเมนเสียชื่อกับผู้ให้บริการอีเมล
   * คนจริงกดรับใบเดียวครั้งเดียว 5 ครั้งเหลือเฟือสำหรับกดพลาดแล้วกดใหม่
   */
  claimInvite: { limit: 5, windowSeconds: 3600 },
  /** ส่งข้อความในเธรด: 30 ครั้งต่อ 5 นาที */
  sendMessage: { limit: 30, windowSeconds: 300 },
  /**
   * แจ้งโอน/บันทึกรับเงิน: 10 ครั้งต่อชั่วโมงต่อผู้ใช้
   *
   * งานหนึ่งชิ้นแจ้งจริงแค่ 1–3 ครั้ง (มัดจำ ยอดที่เหลือ แจ้งใหม่หลังถูกตอบว่ายังไม่ได้รับ)
   * แต่ทุกครั้งส่งอีเมลหาอีกฝ่าย — ไม่จำกัดไว้ก็กลายเป็นช่องยิงอีเมลใส่ครีเอเตอร์ได้
   */
  recordPayment: { limit: 10, windowSeconds: 3600 },
  /**
   * เขียน/แก้รีวิว และตอบรีวิว: 20 ครั้งต่อชั่วโมงต่อผู้ใช้
   *
   * รีวิวหนึ่งออเดอร์มีได้ใบเดียวและตอบได้ครั้งเดียวอยู่แล้ว แต่ "แก้" ได้ไม่จำกัดครั้งใน 7 วัน
   * และการเขียนครั้งแรก/การตอบส่งแจ้งเตือนหาอีกฝ่าย — กันสคริปต์วนยิงเปล่า ๆ
   */
  review: { limit: 20, windowSeconds: 3600 },
  /** ขอ URL อัปโหลดไฟล์ส่งมอบ: 40 ครั้งต่อชั่วโมง (งานหนึ่งชิ้นมีหลายไฟล์ได้) */
  deliveryUpload: { limit: 40, windowSeconds: 3600 },
  /**
   * ขอ URL อัปรูป/วิดีโอสาธารณะ: 100 ครั้งต่อชั่วโมง
   * ลากผลงานเข้าพอร์ตได้ทีละ 12 ไฟล์ และวิดีโอหนึ่งไฟล์ใช้สองครั้ง (ภาพปก + ตัววิดีโอ)
   * — เพดานนี้ไม่ขวางคนจัดร้านจริง แต่กันสคริปต์ที่ขอ URL วนไม่หยุด
   */
  mediaUpload: { limit: 100, windowSeconds: 3600 },
  referenceUpload: { limit: 40, windowSeconds: 3600 },
  /**
   * ขอรหัส OTP: 5 ครั้งต่อชั่วโมง **ต่ออีเมล**
   *
   * ต้องนับต่ออีเมล ไม่ใช่ต่อ IP — ตัวจำกัดของ Better Auth เองผูกกับ IP
   * (createRateLimitKey(ip, path)) ซึ่งกันคนยิงจากหลาย IP ไม่ได้ และของมันเก็บใน
   * memory ซึ่งบน serverless แต่ละ instance นับแยกกันจนแทบไม่มีผล
   * ของเราอยู่บน Postgres จึงนับรวมกันจริงทุก instance
   */
  otpRequest: { limit: 5, windowSeconds: 3600 },
} as const;
