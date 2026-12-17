import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { AlertTriangle, ArrowLeft, CheckCircle2, CircleSlash, ClipboardList } from "lucide-react";
import { OrderStatusPill } from "@/components/status-pill";
import { Card } from "@/components/ui/card";
import { Separator } from "@/components/ui/separator";
import { requireSession } from "@/lib/auth-guard";
import { OrderReferences } from "@/components/app/order-references";
import { getLiveQuote, getOrderForClient } from "@/lib/queries/orders";
import { markThreadRead } from "@/lib/orders/actions";
import { toThreadEntries } from "@/lib/orders/thread";
import { toPaymentRows } from "@/lib/payments/rows";
import { paymentMode } from "@/lib/orders/release";
import { closedText, completionOf, dueHasDate, dueLabel } from "@/lib/orders/labels";
import { withOpenQuoteDeposit } from "@/lib/orders/lifecycle";
import { moneyMoved } from "@/lib/orders/cancel";
import { dueNowCents, payoutChannels } from "@/lib/payments/money";
import { PaymentPanel } from "@/components/app/payment-panel";
import { DeliveryPanel } from "@/components/app/delivery-panel";
import { readDelivery } from "@/lib/delivery/read";
import { canRelease } from "@/lib/orders/release";
import { isTerminal } from "@/lib/orders/state-machine";
import { PromptPayQR } from "@/components/app/promptpay-qr";
import type { PromptPayType } from "@/lib/payments/promptpay-id";
import { WorkPreviewPanel } from "@/components/app/work-preview-panel";
import { OrderThread } from "@/components/app/order-thread";
import { OrderActions } from "@/components/app/order-actions";
import { ListingContract } from "@/components/listing-contract";
import { orderContract } from "@/lib/listings/server";
import { orderVersion } from "@/lib/orders/version";
import { QuoteCard } from "@/components/app/quote-card";
import { Milestones } from "@/components/app/milestones";
import { milestoneView } from "@/lib/milestones/store";
import { milestonePanels } from "@/lib/milestones/rules";
import { ClientReviewCard } from "@/components/app/order-review";
import { getReviewForOrder } from "@/lib/queries/reputation";
import { paidOnce, reviewEligibility } from "@/lib/reputation/review-rules";
import { toOrderReviewView } from "@/lib/reputation/view";
import { formatDate, formatLineAmount, formatMoney } from "@/lib/format";
import { getLocale } from "@/lib/i18n/server";
import { getDictionary } from "@/lib/i18n/dictionaries";
import { shopHref } from "@/lib/routes";
import type { OrderStatus } from "@/lib/types";

type Props = { params: Promise<{ code: string }> };

export const metadata: Metadata = {
  // หน้าคำขอส่วนตัว — ห้ามให้ search engine เก็บ
  robots: { index: false, follow: false },
};

export default async function ClientRequestPage({ params }: Props) {
  const { code } = await params;
  const session = await requireSession();

  const order = await getOrderForClient(code, session.user.id);
  // ไม่ใช่ของเราก็ 404 เหมือนไม่มีอยู่จริง — ไม่บอกว่ามีออเดอร์นี้อยู่แต่เข้าไม่ได้
  if (!order) notFound();

  await markThreadRead(code);

  const locale = await getLocale();
  const t = getDictionary(locale);
  const handle = order.page.user?.handle ?? "";

  // ยังไม่ถึงมัดจำ ให้โอนแค่มัดจำก่อน ไม่ใช่ยอดเต็ม — ตรงกับด่านใน transitionOrder
  const [delivery, contract] = await Promise.all([
    readDelivery(order.id, order.deliveries), orderContract(order, session.user.id),
  ]);
  const { released: releasedRound, releasedFiles } = delivery;
  /**
   * งานจบแล้ว รอบที่ครีเอเตอร์เตรียมไว้แต่ไม่ได้ปล่อยจะไม่มีวันถูกส่ง — ลูกค้าไม่ต้องเห็นเลย
   * เดิมยังโชว์ใต้หัว "รอบถัดไป" พร้อมเหตุผล "ดาวน์โหลดได้เมื่อชำระครบ" ทั้งที่จ่ายครบและปิดงานไปแล้ว
   * ตัดที่หน้านี้ ไม่ใช่แค่ซ่อนในแผง — ชื่อไฟล์ที่ไม่ได้ส่งจะได้ไม่ไปอยู่ใน payload ของหน้าด้วย
   */
  const openRound = isTerminal(order.status as OrderStatus) ? null : delivery.open;
  // ใบเสนอราคาที่ยังกดได้ — ดึงเฉพาะตอนอยู่ในสถานะที่กดได้จริง ไม่งั้นเสีย query เปล่า
  const liveQuote = order.status === "quoted" ? await getLiveQuote(order.id) : null;
  // ยอดใน QR ต้องเป็นตัวเดียวกับที่แผงชำระเงินโชว์ — ใช้ฟังก์ชันเดียวกัน ไม่คำนวณซ้ำสองที่
  const mil = await milestoneView(order.id, session.user.id, liveQuote?.id);
  const panels = milestonePanels(mil.plan,order);
  const amountDue = panels?.payment.due ?? dueNowCents(order);
  const payout = payoutChannels(order.currency, order.page);
  const status = contract?.elapsed ? "expired" : order.status as OrderStatus;
  const mode = paymentMode(status);
  const closed = contract && status === "expired" ? { title: t.sale.expired, body: t.sale.expiredBody }
    : closedText(t, status, completionOf(order.messages));
  const payments = toPaymentRows(order.payments, mil.plan?.allocations);
  // Only a newly submitted request is waiting for the first response.
  const title = closed?.title ?? (status === "requested" ? t.order.sent : t.order.details);
  const hint = closed?.body ?? (status === "requested" ? t.order.sentHint : null);
  /**
   * กำหนดส่งฝั่งลูกค้า — ตัวเดียวกับบอร์ดของครีเอเตอร์ (`dueLabel`) สองฝั่งจึงเห็นตรงกันเสมอ
   * ว่างานเลยกำหนดหรือยัง ถ้าฝั่งหนึ่งขึ้นแดงอีกฝั่งไม่ขึ้น จะเถียงกันจากหน้าจอคนละแบบ
   * รอมัดจำ/รอตอบรับ = บอกเป็นจำนวนวัน ไม่ใช่วันที่ (วันที่ยังเลื่อนได้)
   * ⚠️ `"client"` — งานรอลูกค้าตรวจพรีวิว (`in_review`) ขึ้นข้อความรอเฉย ๆ ไม่ขึ้นเลยกำหนดแดงใส่ลูกค้า
   * ต่างจากครีเอเตอร์โดยตั้งใจแค่จุดนี้ (เหตุผลอยู่ที่ `dueState`)
   * ⚠️ `quoted` ต้องดูมัดจำของใบที่การ์ดข้างล่างโชว์ ไม่ใช่มัดจำเมนูบนแถว (`withOpenQuoteDeposit`)
   */
  const due = contract && !order.depositMetAt ? null : dueLabel(
    t,
    withOpenQuoteDeposit({ ...order, status }, liveQuote?.depositCents, mil.draft?.at(-1)?.day),
    new Date(),
    "client",
  );
  /**
   * รีวิวมีได้เฉพาะงานที่ `completed` (สถานะปลายทาง ย้อนไม่ได้) — สถานะอื่นไม่ต้องเสีย query
   * ฟอร์มเขียนใหม่โชว์เมื่อมีสิทธิ์ตามกติกาเดียวกับ server (`reviewEligibility`) ส่วนรีวิวที่มีแล้ว
   * โชว์เสมอ — ลูกค้าต้องเห็นสิ่งที่ตัวเองเขียนไว้ และเห็นว่าตอนนี้ซ่อนจากหน้าร้านอยู่หรือไม่
   */
  const reviewRow = status === "completed" ? await getReviewForOrder(order.id) : null;
  const canReview = reviewEligibility({ status, paidOnce: paidOnce(order.payments) }) === "ok";

  return (
    <div className="mx-auto w-full max-w-2xl px-4 py-8 [overflow-wrap:anywhere]">
      {handle ? (
        <Link
          href={shopHref(handle)}
          className="inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground"
        >
          <ArrowLeft className="size-4" />
          {order.page.displayName}
        </Link>
      ) : null}

      <Card className="mt-4 gap-4 p-5 sm:p-6">
        <div>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h1 className="flex items-center gap-2 text-lg font-semibold">
              {status === "requested" || status === "completed" ? (
                <CheckCircle2 className="size-5 shrink-0 text-success" />
              ) : closed ? (
                <CircleSlash className="size-5 shrink-0 text-muted-foreground" />
              ) : (
                <ClipboardList className="size-5 shrink-0 text-primary" />
              )}
              {title}
            </h1>
            <OrderStatusPill status={status} />
          </div>
          {hint && <p className="mt-1 text-sm text-muted-foreground">{hint}</p>}
        </div>

        <Separator />

        <dl className="grid grid-cols-[minmax(0,32%)_minmax(0,1fr)] gap-2 text-sm sm:grid-cols-[140px_1fr]">
          <dt className="text-muted-foreground">{t.order.code}</dt>
          <dd className="tabular font-mono font-medium">{order.code}</dd>

          <dt className="text-muted-foreground">{t.order.service}</dt>
          <dd className="min-w-0 wrap-anywhere">{contract?.title ?? order.service?.title ?? "—"}</dd>

          <dt className="text-muted-foreground">{t.order.creator}</dt>
          <dd>{order.page.displayName}</dd>

          {due ? (
            <>
              <dt className="text-muted-foreground">{t.order.dueDate}</dt>
              <dd className="flex flex-wrap items-center gap-x-2 gap-y-1">
                {/* รอมัดจำ/รอตอบรับ = วันที่ยังเลื่อนได้ · รอลูกค้าตรวจ = ไม่ชี้วันที่ให้ดูเหมือนครีเอเตอร์ช้า */}
                {dueHasDate(due) && order.dueAt ? (
                  <span className="tabular">{formatDate(order.dueAt, locale)}</span>
                ) : null}
                <span
                  className={
                    due.tone === "overdue"
                      ? "inline-flex items-center gap-1 font-medium text-destructive"
                      : "text-muted-foreground"
                  }
                >
                  {due.tone === "overdue" ? <AlertTriangle className="size-3.5" /> : null}
                  {due.text}
                </span>
              </dd>
            </>
          ) : null}
        </dl>
      </Card>

      {reviewRow || canReview ? (
        <div className="mt-4">
          <ClientReviewCard
            code={order.code}
            review={reviewRow ? toOrderReviewView(reviewRow, locale) : null}
          />
        </div>
      ) : null}

      {contract && <ListingContract value={contract} locale={locale} />}
      <Card className="mt-4 gap-3 p-6">
        <h2 className="font-medium">{mil.draft ? t.mil.original : t.order.breakdown}</h2>
        <ul className="space-y-2 text-sm">
          {order.items.map((item) => (
            <li key={item.id} className="flex justify-between gap-3">
              <span className="min-w-0 text-muted-foreground wrap-anywhere">
                {item.quantity > 1 ? `${item.label} × ${item.quantity}` : item.label}
              </span>
              <span className="tabular shrink-0">
                {formatLineAmount(
                  item.unitPriceCents * item.quantity,
                  item.kind,
                  t.service.includedInPrice,
                  order.currency,
                  locale,
                )}
              </span>
            </li>
          ))}
        </ul>
        <Separator />
        <div className="flex items-baseline justify-between">
          <span className="font-medium">{t.service.total}</span>
          <span className="tabular text-xl font-semibold">
            {formatMoney(order.totalCents, order.currency, locale)}
          </span>
        </div>
      </Card>

      {order.answers.length > 0 ? (
        <Card className="mt-4 gap-3 p-6">
          <h2 className="font-medium">{t.order.brief}</h2>
          <dl className="space-y-2 text-sm">
            {order.answers.map((a) => (
              <div key={a.id} className="grid gap-1 sm:grid-cols-[140px_1fr] sm:gap-2">
                {/* แสดง label ที่แช่ไว้ตอนสั่ง ไม่ใช่ label ปัจจุบันของฟอร์ม */}
                <dt className="text-muted-foreground [overflow-wrap:anywhere]">{a.fieldLabel}</dt>
                <dd className="whitespace-pre-wrap [overflow-wrap:anywhere]">{Array.isArray(a.value) ? a.value.join("\n") : String(a.value ?? "—")}</dd>
              </div>
            ))}
          </dl>
        </Card>
      ) : null}
      <div className="empty:hidden mt-4"><OrderReferences orderId={order.id} /></div>

      {/*
        เธรดกับปุ่มเป็นคอมโพเนนต์เดียวกับฝั่งครีเอเตอร์ ต่างกันแค่ `actor`
        ปุ่มที่ลูกค้าเห็นจึงมาจาก state machine ชุดเดียวกัน — ไม่มีทางหลุดว่า
        ฝั่งหนึ่งกดได้อีกฝั่งกดไม่ได้เพราะเขียนรายการปุ่มไว้คนละที่
      */}
      <div className="mt-4 space-y-4">
        {mil.plan && <Milestones key={panels?.key} plan={mil.plan} code={code} creator={false} currency={order.currency}
          paid={order.amountPaidCents} deposit={order.depositCents} status={status} round={openRound}/>}
        <WorkPreviewPanel key={`preview:${panels?.key}`} milestone={panels?.preview} code={order.code} viewer="client" status={order.status as OrderStatus} />
        <OrderThread
          code={order.code}
          currency={order.currency}
          entries={toThreadEntries(order.messages)}
          currentUserId={session.user.id}
        />
      </div>

      {/*
        ก่อนครีเอเตอร์ตอบรับ ไม่ต้องมีช่องทางจ่ายเงินให้เห็นเลย
        โอนไปก่อนแล้วครีเอเตอร์ปฏิเสธงาน = เงินอยู่บัญชีเขาแล้วและเราคืนให้ไม่ได้
        (แพลตฟอร์มไม่ได้ถือเงิน) — ด่านจริงอยู่ที่ `recordPayment` ตรงนี้แค่ไม่ล่อให้จ่าย
      */}
      {/*
        มีใบเสนอราคาค้างอยู่ = แสดงใบนั้นแทนข้อความ "รอครีเอเตอร์ตอบรับ"
        เพราะตอนนี้ลูกบอลอยู่ที่ลูกค้า ไม่ใช่ครีเอเตอร์ — บอกว่า "รอ" ทั้งที่
        รอลูกค้าอยู่ คือส่งคนไปนั่งรอสิ่งที่ตัวเองเป็นคนต้องกด
      */}
      {liveQuote ? (
        <div className="mt-4">
          <QuoteCard
            key={liveQuote.id}
            stages={mil.draft}
            enabled={mil.enabled}
            code={order.code}
            currency={order.currency}
            expired={liveQuote.expired}
            quote={{
              id: liveQuote.id,
              lines: liveQuote.lines,
              totalCents: liveQuote.totalCents,
              depositCents: liveQuote.depositCents,
              note: liveQuote.note,
              expiresAt: liveQuote.expiresAt,
            }}
          />
        </div>
      ) : contract && closed && !payments.length ? null : mode !== "open" ? (
        /*
          ออเดอร์ที่จบแล้วต้องบอกตรง ๆ ว่าจบแบบไหน — เดิมตกมาที่ "ยังไม่ต้องโอน รอครีเอเตอร์ตอบรับ"
          ทั้งที่ยกเลิกไปแล้ว และรายการเงินที่จ่ายไปก็หายจากหน้าไปด้วย
          ⚠️ มีรายการเงินเมื่อไหร่ต้องโชว์เสมอ ไม่ว่าสถานะไหน — มันคือหลักฐานตอนคุยเรื่องคืนเงิน
        */
        <Card className="mt-4 gap-3 p-6">
          <div className="space-y-1.5">
            <p className="font-medium">{closed ? closed.title : t.payment.awaitingApproval}</p>
            <p className="text-sm text-muted-foreground">
              {closed ? closed.body : t.payment.awaitingApprovalBody}
            </p>
            {/* เสร็จสมบูรณ์ไม่มีเรื่องคืนเงิน — บอกเฉพาะออเดอร์ที่จบก่อนงานเสร็จแต่มีเงินขยับแล้ว */}
            {closed && status !== "completed" && payments.length > 0 ? (
              <p className="text-sm leading-relaxed">{t.payment.noRefundClient}</p>
            ) : null}
          </div>
          {payments.length > 0 ? (
            <>
              <Separator />
              <PaymentPanel
                finalApproved={Boolean(order.approvedPreviewId) || ["accepted", "delivered", "completed"].includes(order.status)}
                code={order.code}
                viewer="client"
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
      <Card id="payment" className="mt-4 scroll-mt-24 gap-3 p-6">
        <h2 className="font-medium">{t.payment.title}</h2>
        <PaymentPanel
          milestone={panels?.payment}
          listing={!!contract}
          finalApproved={Boolean(order.approvedPreviewId) || ["accepted", "delivered", "completed"].includes(order.status)}
          code={order.code}
          viewer="client"
          totalCents={order.totalCents}
          paidCents={order.amountPaidCents}
          depositCents={order.depositCents}
          currency={order.currency}
          payments={payments}
          hasPayout={payout.available}
          /*
            QR สร้างฝั่ง server แล้วส่งเป็น element ลงมา
            หมายเลข PromptPay จึงไม่เคยถูก serialize ไปอยู่ใน payload ของหน้า
            และ payload ที่ลูกค้าสแกนก็ไม่มีทางถูกแก้จากฝั่ง client
          */
          channels={[
            ...(payout.promptpay ? [{ method: "promptpay" as const, label: "PromptPay", details: null }] : []),
            ...(order.page.bankAccountNumber ? [{ method: "bank_transfer" as const, label: locale === "th" ? "บัญชีธนาคาร" : "Bank transfer", details: <div className="rounded-lg border p-4"><p className="font-medium">{order.page.bankName}</p><p className="mt-1 select-all text-lg font-semibold tabular-nums">{order.page.bankAccountNumber}</p><p className="text-sm">{order.page.bankAccountName}</p></div> }] : []),
            ...(payout.wallet ? [{ method: "true_wallet" as const, label: "TrueMoney Wallet", details: <div className="rounded-lg border p-4"><p className="font-medium">TrueMoney Wallet</p><p className="mt-1 select-all text-lg font-semibold tabular-nums">{payout.wallet}</p><p className="text-sm">{order.page.trueWalletName}</p></div> }] : []),
          ]}
          qr={
            payout.promptpay && amountDue>0 ? (
              <PromptPayQR
                type={(order.page.promptpayType ?? "phone") as PromptPayType}
                id={payout.promptpay}
                payeeName={order.page.promptpayName}
                amountSatang={amountDue}
                locale={locale}
              />
            ) : undefined
          }
        />
      </Card>
      )}

      {releasedRound || openRound ? (
        <Card className="mt-4 gap-3 p-6">
          <DeliveryPanel
            milestone={panels?.delivery}
            code={order.code}
            viewer="client"
            openRound={openRound}
            releasedRound={releasedRound}
            releasedFiles={releasedFiles}
            // ⚠️ ไฟล์ที่ครีเอเตอร์อัปไว้แต่ยังไม่อยู่ในรอบไหนเป็นของครีเอเตอร์คนเดียว — แผงไม่วาดให้ลูกค้าอยู่แล้ว
            // แต่ส่ง prop ไปก็คือส่งชื่อไฟล์กับขนาดไปอยู่ใน payload ของหน้า ลูกค้าเปิดอ่านได้
            pendingFiles={[]}
            canDeliver={canRelease(order)}
            orderStatus={order.status}
          />
        </Card>
      ) : null}

      <Card className="mt-4 p-4 empty:hidden">
        <OrderActions
          milestone={panels?.actions}
          listing={contract ? { pending: contract.pending, paid: canRelease(order) } : undefined}
          code={order.code}
          status={status}
          version={orderVersion(order.updatedAt)}
          actor="client"
          money={moneyMoved(order.amountPaidCents, payments)}
          currency={order.currency}
          revisions={{ used: order.revisionsUsed, allowed: order.revisionsAllowed }}
          // เคยได้ไฟล์แล้ว = ปิดงานระหว่างรอบแก้ได้ (ครีเอเตอร์เปิดรอบแก้แล้วเงียบไป ลูกค้าต้องมีทางออก)
          released={releasedRound !== null}
        />
      </Card>

      {!contract && order.tosSnapshot.length > 0 ? (
        <Card className="mt-4 gap-3 p-6">
          <p className="font-medium">{t.creator.tosTitle}</p>
          <ol className="space-y-1.5 text-sm text-muted-foreground">
            {order.tosSnapshot.map((line, i) => (
              <li key={line} className="flex gap-2">
                <span className="tabular">{i + 1}.</span>
                <span>{line}</span>
              </li>
            ))}
          </ol>
        </Card>
      ) : null}
    </div>
  );
}
