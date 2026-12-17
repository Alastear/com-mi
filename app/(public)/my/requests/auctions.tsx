"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { AuctionClock } from "@/components/auction-clock";
import { ArtImage } from "@/components/art-image";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { acceptAuctionOffer } from "@/lib/auctions/actions";
import type { Participation } from "@/lib/auctions/read";
import { auctionTime, formatMoney } from "@/lib/format";
import { useLocale } from "@/lib/i18n/client";
import { fill } from "@/lib/i18n/dictionaries";
import { auctionHref, orderRequestHref } from "@/lib/routes";

export function MyAuctions({ rows }: { rows: Participation[] }) {
  const { t, locale } = useLocale();
  const a = t.auction;
  const router = useRouter();
  return <section id="auctions" className="mt-6 scroll-mt-20 space-y-3">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 className="text-lg font-medium">{a.mine}</h2>
      <Button variant="ghost" size="sm" onClick={() => router.refresh()}>{t.sale.refresh}</Button>
    </div>
    {rows.map(x => <Card key={x.id} className="gap-3 p-4 text-sm wrap-anywhere">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h3 className="text-base font-semibold">{x.title}</h3>
          <p className="text-muted-foreground">@{x.handle} · {x.invited ? a.offered : a.price}</p>
        </div>
        <p className="text-lg font-semibold text-primary tabular-nums">{formatMoney(x.price, x.currency, locale)}</p>
      </div>
      {x.outcome ? <p>{x.released ? a.released : x.code ? a.winner : x.outcome === "won" ? a.lost : a[x.outcome]}</p> : <>
        {!x.invited && <p>{x.leading ? a.leading : a.outbid} · {x.visible ? fill(a.timing, { when: auctionTime(x.ends, locale) }) : a.paused}</p>}
        <AuctionClock id={x.id} remaining={x.remaining} />
      </>}
      {x.offer && <Offer row={x} offer={x.offer} />}
      {x.code ? <Button asChild><Link href={orderRequestHref(x.code)}>{a.order}</Link></Button> :
        x.visible && <Button variant="outline" asChild><Link href={auctionHref(x.handle, x.id)}>{a.view}</Link></Button>}
    </Card>)}
  </section>;
}

function Offer({ row, offer }: { row: Participation; offer: NonNullable<Participation["offer"]> }) {
  const { t, locale } = useLocale();
  const router = useRouter();
  const [pending, start] = useTransition();
  const [agreed, setAgreed] = useState(false);
  const [error, setError] = useState("");
  return <form className="space-y-3 border-t pt-3" onSubmit={e => {
    e.preventDefault();
    if (!agreed || pending) return;
    start(async () => {
      try {
        const code = await acceptAuctionOffer({ id: row.id, agreed });
        if (code) router.push(orderRequestHref(code));
        else setError(t.auction.errors.changed);
      } catch { setError(t.auction.errors.failed); }
    });
  }}>
    <div className="flex items-start gap-3">
      <ArtImage src={offer.url} alt={row.title} className="size-24 shrink-0 sm:size-32 [&>img]:object-contain" />
      <p className="min-w-0 whitespace-pre-wrap">{offer.description}</p>
    </div>
    <p>{fill(t.sale.timing, { n: offer.days })}</p>
    <p className="font-semibold">{t.sale.rights}</p>
    <p className="whitespace-pre-wrap">{offer.rights}</p>
    {!!offer.terms.length && <>
      <p className="font-semibold">{t.creator.tosTitle}</p>
      <ul className="list-disc space-y-1 ps-5">{offer.terms.map((term, i) => <li key={i} className="whitespace-pre-wrap">{term}</li>)}</ul>
    </>}
    <p className="rounded-lg bg-muted/60 p-3">{fill(t.auction.offerDeadline, { when: auctionTime(row.ends, locale) })}</p>
    <label className="flex cursor-pointer items-start gap-3">
      <input type="checkbox" required checked={agreed} onChange={e => setAgreed(e.target.checked)}
        className="mt-0.5 size-4 shrink-0 accent-primary" disabled={pending} />
      {t.sale.accept}
    </label>
    {error && <p role="alert" className="text-destructive">{error}</p>}
    <Button type="submit" disabled={!agreed || pending} className="h-auto min-h-11 w-full whitespace-normal">{t.auction.accept}</Button>
  </form>;
}
