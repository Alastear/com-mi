"use server";

import { and, eq, isNull } from "drizzle-orm";
import { redirect } from "next/navigation";
import { getDb, schema } from "@/lib/db";
import { isUniqueViolation } from "@/lib/db/pg-error";
import { requireSession } from "@/lib/auth-guard";
import { checkHandle } from "@/lib/handles";
import { ensureShop } from "@/lib/shop/ensure";

export type ClaimResult = { error: "format" | "reserved" | "taken"; attempted: string } | undefined;

/**
 * จอง handle แล้วเปิดหน้าร้านให้พร้อมใช้ทันที
 *
 * ทุก Server Action ต้องเริ่มด้วย requireSession() เสมอ —
 * proxy.ts ไม่ครอบ Server Action และไม่ใช่ชั้นป้องกันจริง
 */
export async function claimHandle(
  _prev: ClaimResult,
  formData: FormData,
): Promise<ClaimResult> {
  const { user } = await requireSession();

  if (user.handle) redirect("/dashboard");
  const attempted = String(formData.get("handle") ?? "");
  const checked = checkHandle(attempted);
  if (!checked.ok) return { error: checked.reason, attempted };

  const db = getDb();

  // เช็คก่อนเพื่อให้ข้อความ error ดูดี แต่ unique constraint ใน DB คือตัวตัดสินจริง
  const existing = await db.query.user.findFirst({
    columns: { id: true },
    where: eq(schema.user.handle, checked.handle),
  });
  if (existing && existing.id !== user.id) return { error: "taken", attempted };

  try {
    const [claimed] = await db
      .update(schema.user)
      .set({ handle: checked.handle, updatedAt: new Date() })
      .where(and(eq(schema.user.id, user.id), isNull(schema.user.handle)))
      .returning({ handle: schema.user.handle });
    if (claimed) await ensureShop(user.id, checked.handle);
  } catch (err) {
    if (isUniqueViolation(err, "user_handle_unique")) return { error: "taken", attempted };
    throw err;
  }

  redirect("/dashboard");
}
