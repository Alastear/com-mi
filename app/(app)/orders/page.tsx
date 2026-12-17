import { OrderBoard } from "@/components/app/order-board";
import { requireCreator } from "@/lib/auth-guard";
import { listOrdersForBoard } from "@/lib/queries/orders";
import { ensureShop } from "@/lib/shop/ensure";
import { dueLabel } from "@/lib/orders/labels";
import { withOpenQuoteDeposit } from "@/lib/orders/lifecycle";
import { orderVersion } from "@/lib/orders/version";
import { getLocale } from "@/lib/i18n/server";
import { getDictionary } from "@/lib/i18n/dictionaries";
import type { OrderStatus } from "@/lib/types";

export default async function OrdersPage() {
  const { user } = await requireCreator();
  await ensureShop(user.id, user.handle);

  const [rows, locale] = await Promise.all([listOrdersForBoard(user.id), getLocale()]);
  const t = getDictionary(locale);

  /**
   * แบนเป็น DTO แบน ๆ ก่อนส่งข้ามไปฝั่ง client
   *
   * ส่งแถวดิบจาก Drizzle ไปตรง ๆ จะพก object ซ้อนและฟิลด์ที่บอร์ดไม่ได้ใช้ข้ามไปด้วย
   * ทั้งที่ต้อง serialize ทุกฟิลด์ลง payload ของหน้า
   *
   * ชื่องานเอาจาก order_item ที่แช่ไว้ตอนสั่ง ไม่ใช่ service.title ปัจจุบัน —
   * ครีเอเตอร์เปลี่ยนชื่อเมนูทีหลังแล้วออเดอร์เก่าต้องยังอ่านเหมือนเดิม
   */
  const orders = rows.map((o) => ({
    id: o.id,
    code: o.code,
    status: o.status as OrderStatus,
    staged: o.staged || o.quotedDay != null,
    title: o.items[0]?.label ?? o.service?.title ?? "",
    clientName: o.client?.name ?? "",
    clientImage: o.client?.image ?? null,
    currency: o.currency,
    totalCents: o.quotedDay != null ? o.quotes[0].totalCents : o.totalCents,
    amountPaidCents: o.amountPaidCents,
    dueAt: o.dueAt ? o.dueAt.toISOString() : null,
    // คิดที่นี่ ไม่ใช่ตอน render ฝั่ง client — ดู `BoardOrder.due`
    // `quoted` ใช้มัดจำของใบที่เปิดอยู่ ตรงกับหน้างานทั้งสองฝั่ง (`withOpenQuoteDeposit`)
    due: dueLabel(t, withOpenQuoteDeposit({ ...o, status: o.status as OrderStatus }, o.quotes[0]?.depositCents, o.quotedDay)),
    createdAt: o.createdAt.toISOString(),
    version: orderVersion(o.updatedAt),
  }));

  return (
    <div className="mx-auto w-full max-w-[1400px] px-4 py-6 lg:py-8">
      <OrderBoard orders={orders} />
    </div>
  );
}
