import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { AlertTriangle, ArrowLeft } from "lucide-react";
import { OrderStatusPill } from "@/components/status-pill";
import { OrderActions } from "@/components/app/order-actions";
import { orderVersion } from "@/lib/orders/version";
import { WorkPreviewPanel } from "@/components/app/work-preview-panel";
import { OrderThread } from "@/components/app/order-thread";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { Separator } from "@/components/ui/separator";
import { UserAvatar } from "@/components/user-avatar";
import { requireCreator } from "@/lib/auth-guard";
import { OrderReferences } from "@/components/app/order-references";
import { getLiveQuote, getOrderForCreator } from "@/lib/queries/orders";
import { markThreadRead } from "@/lib/orders/actions";
import { toThreadEntries } from "@/lib/orders/thread";
import { toPaymentRows } from "@/lib/payments/rows";
import { payoutChannels } from "@/lib/payments/money";
import { PaymentPanel } from "@/components/app/payment-panel";
import { ListingContract } from "@/components/listing-contract";
import { orderContract } from "@/lib/listings/server";
import { DeliveryPanel } from "@/components/app/delivery-panel";
import { QuoteBuilder } from "@/components/app/quote-builder";
import { Milestones } from "@/components/app/milestones";
import { milestoneView } from "@/lib/milestones/store";
import { milestonePanels } from "@/lib/milestones/rules";
import { CreatorReviewCard } from "@/components/app/order-review";
import { getReviewForOrder } from "@/lib/queries/reputation";
import { toOrderReviewView } from "@/lib/reputation/view";
import { readDelivery } from "@/lib/delivery/read";
import { canRelease, paymentMode } from "@/lib/orders/release";
import { depositPercentOf } from "@/lib/orders/pricing";
import { closedText, completionOf, dueLabel } from "@/lib/orders/labels";
import { withOpenQuoteDeposit } from "@/lib/orders/lifecycle";
import { moneyMoved } from "@/lib/orders/cancel";
import { formatLineAmount, formatMoney, formatRelative } from "@/lib/format";
import { getLocale } from "@/lib/i18n/server";
import { getDictionary } from "@/lib/i18n/dictionaries";
import type { OrderStatus } from "@/lib/types";

type Props = { params: Promise<{ code: string }> };

export const metadata: Metadata = {
  // หน้างานส่วนตัว — ห้าม index
  robots: { index: false, follow: false },
};

export default async function OrderPage({ params }: Props) {
  const { code } = await params;
  const { user } = await requireCreator();

  const order = await getOrderForCreator(code, user.id);
  // ไม่ใช่งานของร้านเรา = 404 เหมือนไม่มีอยู่จริง
  if (!order) notFound();

  // เปิดหน้าแล้วถือว่าอ่าน — ทำหลังโหลดข้อมูลเสร็จ จะได้ไม่ต้องรอ DB สองรอบก่อนวาดหน้า
  await markThreadRead(code);

  const locale = await getLocale();
  const t = getDictionary(locale);
  const [delivery, contract] = await Promise.all([
    readDelivery(order.id, order.deliveries), orderContract(order, user.id),
  ]);
  const {
    open: openRound,
    released: releasedRound,
    releasedFiles,
    pendingFiles,
  } = delivery;
  const remaining = order.totalCents - order.amountPaidCents;
  const payout = payoutChannels(order.currency, order.page);
  const status = contract?.elapsed ? "expired" : order.status as OrderStatus;
  const mode = paymentMode(status);
  const closed = contract && status === "expired" ? { title: t.sale.expired, body: t.sale.expiredBody }
    : closedText(t, status, completionOf(order.messages));

  /**
   * ออกใบเสนอราคาได้ก่อนลูกค้าตอบรับเท่านั้น — หลังจากนั้นราคาถือว่าตกลงกันแล้ว
   * และมีเงินเข้ามาเกี่ยวข้องได้ การเปลี่ยนราคาทีหลังต้องเป็นเรื่องที่คุยกันใหม่
   */
  const quotable = ["requested", "reviewing", "quoted"].includes(order.status);
  const liveQuote = quotable ? await getLiveQuote(order.id) : null;
  const mil = await milestoneView(order.id, user.id, liveQuote?.id);
  const payments = toPaymentRows(order.payments, mil.plan?.allocations);
  const panels = milestonePanels(mil.plan,order);
  /**
   * ตัวเดียวกับบอร์ดและหน้าลูกค้า — งานที่ส่งแล้ว/จบแล้วไม่ขึ้น และรอมัดจำอยู่ไม่นับว่าเลย
   * ⚠️ `quoted` ใช้มัดจำของใบที่เปิดอยู่ (`withOpenQuoteDeposit`) — ต้องคิดหลังโหลดใบแล้ว
   */
  const due = contract && !order.depositMetAt ? null : dueLabel(t,
    withOpenQuoteDeposit({ ...order, status }, liveQuote?.depositCents, mil.draft?.at(-1)?.day));
  // รีวิวมีได้เฉพาะงานที่ `completed` — สถานะอื่นไม่ต้องเสีย query
  const reviewRow = status === "completed" ? await getReviewForOrder(order.id) : null;

  return (
    <div className="mx-auto w-full max-w-5xl px-4 py-6 lg:py-8">
      <Link
        href="/orders"
        className="inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground"
      >
        <ArrowLeft className="size-4" />
        {t.order.title}
      </Link>

      <div className="mt-3 flex flex-wrap items-center gap-3">
        <h1 className="tabular font-mono text-lg font-semibold">#{order.code}</h1>
        <OrderStatusPill status={status} />
        {due ? (
          <span
            className={
              due.tone === "overdue"
                ? "tabular inline-flex items-center gap-1 text-sm font-medium text-destructive"
                : "tabular text-sm text-muted-foreground"
            }
          >
            {due.tone === "overdue" ? <AlertTriangle className="size-3.5" /> : null}
            {due.text}
          </span>
        ) : null}
      </div>

      {/*
        ⚠️ `grid-cols-1` (= minmax(0, 1fr)) ต้องมี — ไม่ใส่ คอลัมน์บนมือถือเป็น `auto`
        ที่ถูกดันกว้างตามข้อความ `truncate` (nowrap) ข้างใน ชื่อไฟล์ส่งมอบยาว ๆ
        จึงทำให้ทั้งหน้าเลื่อนแนวนอนที่ 390px แทนที่จะถูกตัดเป็น "…"
      */}
      <div className="mt-6 grid grid-cols-1 gap-6 xl:grid-cols-[minmax(0,1fr)_360px] xl:items-start">
        <div className="space-y-6">
          {contract && <ListingContract value={contract} locale={locale} creator />}
          {/* รีวิวอยู่บนสุด — งานจบแล้ว สิ่งเดียวที่ร้านยังทำได้กับออเดอร์นี้คือตอบรีวิว (ครั้งเดียว) */}
          {reviewRow ? (
            <CreatorReviewCard code={order.code} review={toOrderReviewView(reviewRow, locale)} />
          ) : null}

          {mil.plan && <Milestones key={panels?.key} plan={mil.plan} code={code} creator currency={order.currency}
            paid={order.amountPaidCents} deposit={order.depositCents} status={status} round={openRound} hasLoose={pendingFiles.length>0}/>}
          <WorkPreviewPanel key={`preview:${panels?.key}`} milestone={panels?.preview} code={order.code} viewer="creator" status={order.status as OrderStatus} />
          <OrderThread
            code={order.code}
            currency={order.currency}
            entries={toThreadEntries(order.messages)}
            currentUserId={user.id}
          />

          {quotable ? (
            <QuoteBuilder
              key={liveQuote?.id}
              milestones={mil.enabled}
              draft={mil.draft}
              code={order.code}
              currency={order.currency}
              /* ตั้งต้นจากใบที่ค้างอยู่ ถ้าไม่มีก็จากรายการที่ลูกค้าสั่งมา */
              initialLines={
                liveQuote
                  ? liveQuote.lines
                  : order.items.map((i) => ({
                      label: i.label,
                      amountCents: i.unitPriceCents * i.quantity,
                    }))
              }
              outstandingCents={liveQuote ? liveQuote.totalCents : null}
              /*
                กู้เปอร์เซ็นต์คืนจากจำนวนเงินที่เก็บไว้ — เก็บเป็นเงินเพราะด่านมัดจำ
                เทียบกับยอดที่จ่ายมาตรง ๆ การปัดเป็นบาทเต็มทำให้เพี้ยนได้ไม่ถึง 1%
                `Math.round` จึงคืนปุ่มเดิมที่ครีเอเตอร์เคยกดไว้เสมอ
              */
              /*
                ยังไม่มีใบ แต่ออเดอร์จากเมนูมีมัดจำอยู่แล้ว = ตั้งต้นจากมัดจำนั้น ไม่ใช่ 50
                ลูกค้าเห็น "มัดจำ 25%" บนฟอร์มสั่งงานมาแล้ว ถ้าปุ่มเริ่มที่ 50 แล้วครีเอเตอร์
                กดส่งโดยไม่ได้ดู ลูกค้าจะเจอมัดจำคนละตัวกับที่ตกลงไว้
                ออเดอร์ที่มัดจำ 0 ยังเริ่มที่ 50 เหมือนเดิม — เมนูเก่าทุกเมนูเป็น 0 เพราะยังไม่เคยมีช่องนี้
                จึงแยกไม่ออกว่า "ตั้งใจไม่เก็บ" หรือ "ยังไม่เคยตั้ง"
              */
              initialDepositPercent={
                liveQuote && liveQuote.totalCents > 0
                  ? depositPercentOf(liveQuote.depositCents, liveQuote.totalCents)
                  : order.depositCents > 0
                    ? depositPercentOf(order.depositCents, order.totalCents)
                    : 50
              }
            />
          ) : null}

          {order.answers.length > 0 ? (
            <Card className="gap-3 p-5">
              <p className="font-medium">{t.order.brief}</p>
              <dl className="space-y-2 text-sm">
                {order.answers.map((a) => (
                  <div key={a.id} className="grid gap-1 sm:grid-cols-[160px_1fr] sm:gap-2">
                    {/* label ที่แช่ไว้ตอนสั่ง ไม่ใช่ label ปัจจุบันของฟอร์ม */}
                    <dt className="text-muted-foreground [overflow-wrap:anywhere]">{a.fieldLabel}</dt>
                    <dd className="whitespace-pre-wrap [overflow-wrap:anywhere]">{Array.isArray(a.value) ? a.value.join("\n") : String(a.value ?? "—")}</dd>
                  </div>
                ))}
              </dl>
            </Card>
          ) : null}
          <OrderReferences orderId={order.id} />
        </div>

        <aside className="space-y-4">
          <Card className="gap-3 p-5">
            <p className="text-sm font-medium">{t.order.client}</p>
            <div className="flex items-center gap-3">
              <UserAvatar
                user={{
                  name: order.client?.name ?? "",
                  email: order.client?.email ?? "",
                  image: order.client?.image,
                }}
                className="size-9"
              />
              <div className="min-w-0">
                <p className="truncate text-sm font-medium">{order.client?.name ?? "—"}</p>
                <p className="truncate text-xs text-muted-foreground">
                  {formatRelative(order.createdAt, locale)}
                </p>
              </div>
            </div>
          </Card>

          <Card className="gap-3 p-5">
            <p className="text-sm font-medium">{mil.draft ? t.mil.original : t.order.service}</p>
            <ul className="space-y-1.5 text-sm">
              {order.items.map((i) => (
                <li key={i.id} className="flex justify-between gap-3">
                  <span className="min-w-0 text-muted-foreground wrap-anywhere">
                    {i.quantity > 1 ? `${i.label} × ${i.quantity}` : i.label}
                  </span>
                  <span className="tabular shrink-0">
                    {formatLineAmount(
                      i.unitPriceCents * i.quantity,
                      i.kind,
                      t.service.includedInPrice,
                      order.currency,
                      locale,
                    )}
                  </span>
                </li>
              ))}
            </ul>
            <Separator />
            <div className="flex justify-between">
              <span className="text-sm font-medium">{t.order.total}</span>
              <span className="tabular font-semibold">
                {formatMoney(order.totalCents, order.currency, locale)}
              </span>
            </div>
            <div className="flex justify-between text-sm">
              <span className="text-muted-foreground">{t.order.paid}</span>
              <span className="tabular">
                {formatMoney(order.amountPaidCents, order.currency, locale)}
              </span>
            </div>
            {/*
              ออเดอร์ที่ยกเลิก/ปฏิเสธ/หมดอายุไม่มียอดค้างให้ใครต้องจ่ายอีก — เดิมขึ้น "คงเหลือ ฿X"
              สีเตือนบนงานที่ยกเลิกไปแล้ว อ่านเหมือนลูกค้ายังติดเงินอยู่ (แผงเงินฝั่งนี้ก็ไม่โชว์ยอดค้างแล้ว)
              `completed` ยังโชว์ — งานที่เสร็จแล้วยังเคลียร์ยอดที่เหลือได้ (`paymentMode`)
            */}
            {mode === "closed" || mil.draft ? null : remaining > 0 ? (
              <div className="flex justify-between text-sm">
                <span className="text-muted-foreground">{t.order.remaining}</span>
                <span className="tabular text-warning">
                  {formatMoney(remaining, order.currency, locale)}
                </span>
              </div>
            ) : (
              <Badge variant="secondary" className="self-start">
                {t.order.fullyPaid}
              </Badge>
            )}
            <div className="flex justify-between text-sm">
              <span className="text-muted-foreground">{t.order.revisionsUsed}</span>
              <span className="tabular">
                {order.revisionsUsed} / {order.revisionsAllowed}
              </span>
            </div>
          </Card>

          {/*
            ก่อนตอบรับ ลูกค้ายังจ่ายไม่ได้ — บอกครีเอเตอร์ตรง ๆ ว่าปุ่มไหนเป็นตัวปลด
            ออเดอร์ที่จบแล้วบอกว่าจบแบบไหน แล้วโชว์รายการเงินแบบอ่านอย่างเดียว
            ⚠️ เดิมออเดอร์ที่ยกเลิกหลังจ่ายเงินตกมาที่ "ลูกค้ายังจ่ายไม่ได้จนกว่าคุณจะกดรับงาน"
            และรายการเงินหายไปจากหน้า — มีรายการเมื่อไหร่ต้องโชว์เสมอ
          */}
          {mode !== "open" ? (
            <Card className="gap-3 p-5">
              <div className="space-y-1.5">
                <p className="text-sm font-medium">{closed ? closed.title : t.payment.title}</p>
                <p className="text-sm text-muted-foreground">
                  {closed ? closed.body : t.payment.awaitingApprovalCreator}
                </p>
                {closed && status !== "completed" && payments.length > 0 ? (
                  <p className="text-sm leading-relaxed">{t.payment.noRefundCreator}</p>
                ) : null}
              </div>
              {payments.length > 0 ? (
                <>
                  <Separator />
                  <PaymentPanel
              finalApproved={Boolean(order.approvedPreviewId) || ["accepted", "delivered", "completed"].includes(order.status)}
                    code={order.code}
                    viewer="creator"
                    totalCents={order.totalCents}
                    paidCents={order.amountPaidCents}
                    depositCents={order.depositCents}
                    currency={order.currency}
                    payments={payments}
                    hasPayout={payout.available}
                    closed
                  />
                </>
              ) : null}
            </Card>
          ) : (
          <Card id="payment" className="scroll-mt-24 gap-3 p-5">
            <p className="text-sm font-medium">{t.payment.title}</p>
            <PaymentPanel
              milestone={panels?.payment}
              listing={!!contract}
              finalApproved={Boolean(order.approvedPreviewId) || ["accepted", "delivered", "completed"].includes(order.status)}
              code={order.code}
              viewer="creator"
              totalCents={order.totalCents}
              paidCents={order.amountPaidCents}
              depositCents={order.depositCents}
              currency={order.currency}
              payments={payments}
              // ครีเอเตอร์ไม่ต้องเห็น QR ของตัวเอง แต่ต้องรู้ว่าตั้งค่ารับเงินแล้วหรือยัง
              hasPayout={payout.available}
            />
          </Card>
          )}

          <Card className="gap-3 p-5">
            <DeliveryPanel
              milestone={panels?.delivery}
              code={order.code}
              viewer="creator"
              openRound={openRound}
              releasedRound={releasedRound}
              releasedFiles={releasedFiles}
              pendingFiles={pendingFiles}
              canDeliver={canRelease(order)}
              orderStatus={order.status}
            />
          </Card>

          {order.privateNote ? (
            <Card className="gap-1.5 border-dashed p-5">
              <p className="text-xs font-medium">{t.order.privateNote}</p>
              <p className="text-sm whitespace-pre-wrap">{order.privateNote}</p>
              <p className="text-xs text-muted-foreground">{t.order.privateNoteHint}</p>
            </Card>
          ) : null}
        </aside>
      </div>

      {/* ไม่ให้ปุ่มรับงานแบบเดิมลอยทับช่องกรอกเมื่อร้านเขียนข้อตกลงหลายงวด */}
      <Card className={mil.plan || mil.draft || (quotable && mil.enabled)
        ? "mt-6 p-4 empty:hidden" : "sticky bottom-4 mt-6 p-4 shadow-lg empty:hidden"}>
        <OrderActions
          milestone={panels?.actions}
          listing={contract ? { pending: contract.pending, paid: canRelease(order) } : undefined}
          code={order.code}
          status={status}
          version={orderVersion(order.updatedAt)}
          actor="creator"
          money={moneyMoved(order.amountPaidCents, payments)}
          currency={order.currency}
        />
      </Card>
    </div>
  );
}
