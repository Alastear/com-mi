"use client";

import { useState, useTransition } from "react";
import { ScheduleTerms } from "./milestone-terms";
import type { Stage } from "@/lib/milestones/rules";
import { useRouter } from "next/navigation";
import { Check, FileText, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Separator } from "@/components/ui/separator";
import { useLocale } from "@/lib/i18n/client";
import { formatMoney } from "@/lib/format";
import { acceptQuote } from "@/lib/orders/quote";
import { acceptQuoteFailure } from "@/lib/orders/labels";

/**
 * ใบเสนอราคาฝั่งลูกค้า
 *
 * ⚠️ ปุ่มยอมรับส่ง `quoteId` ไปด้วยเสมอ ไม่ใช่แค่ `code`
 *
 * ถ้าส่งแค่ code แล้วครีเอเตอร์ออกใบใหม่ระหว่างที่หน้านี้ค้างอยู่ ลูกค้าจะกดยอมรับ
 * ราคาที่ยังไม่เคยเห็น พอส่ง id ไปด้วย ใบเก่าถูกปิดแล้วจะได้ `superseded`
 * แล้วเรารีเฟรชหน้าให้อ่านใบใหม่ — ปฏิเสธแล้วให้อ่านใหม่ ดีกว่าผูกพันเงียบ ๆ
 */
export function QuoteCard({
  code,
  currency,
  expired,
  stages,
  enabled,
  quote,
}: {
  code: string;
  currency: string;
  /**
   * คิดจากเวลาฝั่งเซิร์ฟเวอร์แล้วส่งมา ไม่ได้เทียบ `Date.now()` ตอน render
   * เพราะหน้านี้ render สองรอบ (เซิร์ฟเวอร์แล้วเบราว์เซอร์) เวลาคนละค่าจะทำให้
   * HTML สองฝั่งไม่ตรงกัน — และด่านจริงอยู่ที่ `acceptQuote()` อยู่แล้ว
   */
  expired: boolean;
  stages?: Stage[] | null;
  enabled?: boolean;
  quote: {
    id: string;
    lines: Array<{ label: string; amountCents: number }>;
    totalCents: number;
    depositCents: number;
    note: string;
    expiresAt: Date | null;
  };
}) {
  const { t, locale } = useLocale();
  const router = useRouter();
  const [pending, start] = useTransition();
  const [agreed,setAgreed] = useState(false);

  function accept() {
    start(async () => {
      const res = await acceptQuote({ code, quoteId: quote.id, agreement: stages && agreed ? quote.id : undefined });
      if (res.ok) {
        toast.success(t.quote.accepted);
        router.refresh();
        return;
      }
      // ใบถูกเปลี่ยน หมดอายุ ถูกถอน หรือออเดอร์ไปต่อแล้ว = ดึงของใหม่มาให้ดู ไม่ใช่แค่บอกว่าพลาด
      const fail = acceptQuoteFailure(t, res.error);
      toast.error(fail.message);
      if (fail.refresh) router.refresh();
    });
  }

  return (
    <Card className="gap-3 border-primary/40 bg-primary/[0.03] p-5">
      <div className="flex items-center gap-2">
        <FileText className="size-4 text-primary" />
        <p className="font-medium">{t.quote.cardTitle}</p>
      </div>

      {stages ? <ScheduleTerms rows={stages} currency={currency} /> : <ul className="space-y-1.5 text-sm">
        {quote.lines.map((l, i) => (
          <li key={i} className="flex justify-between gap-3">
            <span className="text-muted-foreground">{l.label}</span>
            <span className="tabular shrink-0">
              {formatMoney(l.amountCents, currency, locale)}
            </span>
          </li>
        ))}
      </ul>}

      <Separator />

      <div className="flex justify-between">
        <span className="font-medium">{t.order.total}</span>
        <span className="tabular text-lg font-semibold">
          {formatMoney(quote.totalCents, currency, locale)}
        </span>
      </div>

      {quote.depositCents > 0 ? (
        <p className="tabular text-sm text-muted-foreground">
          {t.quote.depositDue.replace(
            "{amount}",
            formatMoney(quote.depositCents, currency, locale),
          )}
        </p>
      ) : null}

      {quote.note ? (
        <p className="rounded-lg bg-muted/60 p-3 text-sm whitespace-pre-wrap">{quote.note}</p>
      ) : null}

      {quote.expiresAt && !expired ? (
        <p className="text-xs text-muted-foreground">
          {t.quote.expiresOn.replace(
            "{date}",
            new Intl.DateTimeFormat(locale === "th" ? "th-TH" : "en-GB", {
              dateStyle: "medium",
            }).format(quote.expiresAt),
          )}
        </p>
      ) : null}

      {/* หมดอายุแล้วกดยังไงก็ไม่ผ่าน — ปุ่มที่กดไม่ได้ผลคือปุ่มที่ไม่ควรกดได้ */}
      {stages && !expired && (enabled ? <label className="flex items-start gap-2 text-sm">
        <input type="checkbox" className="mt-1 size-4 shrink-0 accent-primary" checked={agreed} onChange={e=>setAgreed(e.target.checked)} />
        {t.mil.consent}
      </label> : <p>{t.mil.inactive}</p>)}
      <Button onClick={accept} disabled={pending || expired || (!!stages && (!enabled || !agreed))} className="w-full">
        {pending ? <Loader2 className="size-4 animate-spin" /> : <Check className="size-4" />}
        {expired ? t.quote.expiredCta : t.quote.accept}
      </Button>
      <p className="text-center text-xs text-muted-foreground">
        {expired ? t.quote.expiredHint : t.quote.acceptHint}
      </p>
    </Card>
  );
}
