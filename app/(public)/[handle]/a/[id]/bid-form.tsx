"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { placeBid, reportAuction } from "@/lib/auctions/actions";
import { MAX_BID } from "@/lib/auctions/rules";
import { formatMoney } from "@/lib/format";
import { useLocale } from "@/lib/i18n/client";
import { fill } from "@/lib/i18n/dictionaries";

export function RefreshPrice() {
  const router = useRouter();
  const { t } = useLocale();
  return <Button size="sm" variant="ghost" onClick={() => router.refresh()}><RefreshCw aria-hidden />{t.auction.reload}</Button>;
}

export function BidForm({ id, version, minimum, currency }: { id: string; version: number; minimum: number; currency: string }) {
  const router = useRouter();
  const { t, locale } = useLocale();
  const a = t.auction;
  const [amount, setAmount] = useState(String(minimum));
  const [agreed, setAgreed] = useState(false);
  const [error, setError] = useState("");
  const [pending, start] = useTransition();
  const [request, setRequest] = useState("");
  const valid = Number.isInteger(Number(amount)) && Number(amount) >= minimum && Number(amount) <= MAX_BID;
  const money = (value: number) => formatMoney(value * 100, currency, locale);
  return <form className="space-y-3" onSubmit={e => {
    e.preventDefault();
    if (pending || !agreed || !valid) return;
    const key = request || crypto.randomUUID();
    setRequest(key);
    setError("");
    start(async () => {
      try {
        const result = await placeBid({ id, version, amount: Number(amount), agreed, request: key });
        setAgreed(false);
        setRequest("");
        if (result === "accepted") router.refresh();
        else setError(a.errors[result]);
      } catch { setError(a.errors.failed); }
    });
  }}>
    <label className="grid min-w-0 gap-1.5 font-medium">{a.bid} ({currency})
      <Input name="amount" type="number" min={minimum} max={MAX_BID} required inputMode="numeric"
        value={amount} disabled={pending} onChange={e => {
          setAmount(e.target.value); setAgreed(false); setRequest(""); setError("");
        }} />
    </label>
    <p>{fill(a.minimum, { amount: money(minimum) })}</p>
    <label className="flex cursor-pointer items-start gap-3">
      <input type="checkbox" checked={agreed} required disabled={pending || !valid} onChange={e => setAgreed(e.target.checked)}
        className="mt-0.5 size-4 shrink-0 accent-primary" />
      {a.consent}
    </label>
    {error && <p role="alert" className="text-destructive">{error}{" "}
      <button type="button" className="underline" onClick={() => router.refresh()}>{t.sale.refresh}</button>
    </p>}
    <Button type="submit" disabled={!valid || !agreed || pending} className="h-auto min-h-11 w-full whitespace-normal">
      {pending ? t.common.loading : valid ? fill(a.submit, { amount: money(Number(amount)) }) : a.bid}
    </Button>
  </form>;
}

export function ReportForm({ id }: { id: string }) {
  const { t } = useLocale();
  const a = t.auction;
  const [pending, start] = useTransition();
  const [message, setMessage] = useState("");
  return <details className="text-sm">
    <summary className="cursor-pointer text-muted-foreground">{a.report}</summary>
    <form className="mt-3 space-y-3" onSubmit={e => {
      e.preventDefault();
      const reason = new FormData(e.currentTarget).get("reason");
      start(async () => {
        try {
          const result = await reportAuction({ id, reason });
          setMessage(result === "reported" || result === "duplicate" ? a[result] : a.errors[result]);
        } catch { setMessage(a.errors.failed); }
      });
    }}>
      <label className="grid gap-2">{a.reason}<Textarea required minLength={5} maxLength={500} name="reason" rows={3} /></label>
      <Button variant="outline" disabled={pending || message === a.reported}>{a.send}</Button>
      <p role="status">{message}</p>
    </form>
  </details>;
}
