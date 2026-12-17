"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Gavel } from "lucide-react";
import { toast } from "sonner";
import { AuctionClock } from "@/components/auction-clock";
import { AuctionRules } from "@/components/auction-rules";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { manageAuction } from "@/lib/auctions/actions";
import type { SellerRound } from "@/lib/auctions/read";
import { MAX_BID, type Manage } from "@/lib/auctions/rules";
import { auctionTime, formatMoney } from "@/lib/format";
import { useLocale } from "@/lib/i18n/client";
import { fill } from "@/lib/i18n/dictionaries";
import { HOLD_HOURS } from "@/lib/listings/rules";
import type { StudioListing } from "@/lib/listings/sql";
import { auctionHref, orderHref } from "@/lib/routes";

export function AuctionControls({ item, round, enabled, handle }: {
  item: StudioListing; round?: SellerRound; enabled: boolean; handle: string;
}) {
  const router = useRouter();
  const { t, locale } = useLocale();
  const a = t.auction;
  const [pending, start] = useTransition();
  const [confirm, setConfirm] = useState<Manage["action"]>();
  const [error, setError] = useState("");
  const base = { listing: item.id, revision: item.revision };
  const money = (cents: number) => formatMoney(cents, item.currency, locale);
  const free = !round || (round.outcome && (!round.code || round.released));
  const save = (x: Manage) => start(async () => {
    setError("");
    try {
      const result = await manageAuction(x);
      if (result !== "saved") { setError(a.errors[result]); return; }
      setConfirm(undefined);
      toast.success(t.sale.saved);
    } catch { setError(a.errors.failed); }
  });
  if (!round && !enabled) return null;
  const cancel = <Button type="button" variant="outline" disabled={pending} onClick={() => setConfirm(undefined)}>{t.common.cancel}</Button>;
  return <div className="space-y-3 border-t pt-3 text-sm wrap-anywhere">
    {round && <>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
        <strong className="text-base tabular-nums">{money(round.price)}</strong>
        {round.invited ? a.offered : fill(a.count, { n: round.version })}
        {round.outcome ? <span>{a[round.outcome]}</span> : <AuctionClock id={round.id} remaining={round.remaining} />}
      </div>
      {!round.outcome && <p>{fill(a.timing, { when: auctionTime(round.ends, locale) })}</p>}
      {round.code && <p>{round.released ? a.released : round.sold ? t.sale.status.sold : a.reserved}
        {round.expires && <> · {fill(t.sale.buyerDeadline, { when: auctionTime(round.expires, locale) })}</>}</p>}
      {!enabled && !round.outcome && !round.invited && <p>{a.paused}</p>}
    </>}
    {!confirm && <div className="flex flex-wrap gap-2">
      {enabled && free && <Button variant="outline" onClick={() => setConfirm("open")}>
        <Gavel aria-hidden />{round ? a.restart : a.open}
      </Button>}
      {round && <>
        {round.code && <Button asChild><Link href={orderHref(round.code)}>{a.order}</Link></Button>}
        {enabled && !round.invited && <Button variant="outline" asChild><Link href={auctionHref(handle, round.id)}>{a.view}</Link></Button>}
        {enabled && free && !!round.next_price && <Button onClick={() => setConfirm("offer")}>{a.offer}</Button>}
        {!round.outcome && !round.invited && !round.version && round.remaining > 0 &&
          <Button variant="ghost" onClick={() => setConfirm("cancel")}>{a.cancel}</Button>}
        {(free || round.sold) && <Button variant="ghost" onClick={() => setConfirm("archive")}>{t.sale.archive}</Button>}
        <Button variant="ghost" onClick={() => router.refresh()}>{t.sale.refresh}</Button>
      </>}
    </div>}
    {confirm === "open" && <form onSubmit={e => {
      e.preventDefault();
      const data = new FormData(e.currentTarget);
      save({ ...base, action: "open", start: Number(data.get("start")), step: Number(data.get("step")), hours: Number(data.get("hours")) });
    }}>
      <fieldset className="min-w-0 space-y-3" disabled={pending}>
        <legend className="mb-2 font-semibold">{a.open} · {item.currency}</legend>
        <div className="grid gap-3 sm:grid-cols-3">
          <label className="grid min-w-0 gap-1.5">{a.start}
            <Input required name="start" type="number" inputMode="numeric" min={1} max={MAX_BID} defaultValue={item.price_cents / 100} />
          </label>
          <label className="grid min-w-0 gap-1.5">{a.step}
            <Input required name="step" type="number" inputMode="numeric" min={1} max={MAX_BID} defaultValue={round ? round.step / 100 : 1} />
          </label>
          <label className="grid min-w-0 gap-1.5">{a.hours}
            <Input required name="hours" type="number" inputMode="numeric" min={1} max={168} defaultValue={24} />
          </label>
        </div>
        <AuctionRules t={t} />
        <p>{a.sellerPolicy} {a.noBid}</p>
        <div className="flex flex-wrap gap-2">{cancel}<Button type="submit">{a.launch}</Button></div>
      </fieldset>
    </form>}
    {confirm && confirm !== "open" && round && <div className="space-y-3">
      {confirm === "offer" && round.next_price ? <>
        <p className="font-medium">{fill(a.offerAt, { amount: money(round.next_price) })}</p>
        <p>{fill(a.offerPolicy, { hours: HOLD_HOURS })}</p>
      </> : <p>{confirm === "archive" ? t.sale.archiveHint : a.cancel + "?"}</p>}
      <div className="flex flex-wrap gap-2">{cancel}
        <Button disabled={pending} onClick={() => save({ ...base, action: confirm, previous: round.id })}>{t.common.confirm}</Button>
      </div>
    </div>}
    {error && <p role="alert" className="text-destructive">{error}{" "}
      <button className="underline" onClick={() => { setConfirm(undefined); router.refresh(); }}>{t.sale.refresh}</button>
    </p>}
  </div>;
}
