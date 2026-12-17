import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft, Gavel } from "lucide-react";
import { ArtImage } from "@/components/art-image";
import { AuctionClock } from "@/components/auction-clock";
import { AuctionRules } from "@/components/auction-rules";
import { ShopThemeSurface } from "@/components/shop-theme-surface";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { AuctionId, MAX_BID } from "@/lib/auctions/rules";
import { auctionDetail } from "@/lib/auctions/server";
import { getSession } from "@/lib/auth-guard";
import { normalizeHandle, redirectToCanonicalHandle } from "@/lib/canonical";
import { auctionTime, formatMoney } from "@/lib/format";
import { fill, getDictionary } from "@/lib/i18n/dictionaries";
import { getLocale } from "@/lib/i18n/server";
import { getShopByHandle } from "@/lib/queries/creator";
import { auctionHref, dynamicHref, orderRequestHref, shopHref } from "@/lib/routes";
import { BidForm, RefreshPrice, ReportForm } from "./bid-form";

export const metadata = { robots: { index: false, follow: false } };

export default async function AuctionPage({ params }: { params: Promise<{ handle: string; id: string }> }) {
  const { handle, id } = await params;
  if (!AuctionId.safeParse(id).success) notFound();
  const canonical = auctionHref(normalizeHandle(handle), id);
  redirectToCanonicalHandle(handle, canonical);
  const [shop, session, locale] = await Promise.all([getShopByHandle(handle), getSession(), getLocale()]);
  if (!shop?.isPublished || shop.status !== "open" || shop.isDemo) notFound();
  const item = await auctionDetail(shop.id, id, session && { userId: session.user.id, sessionId: session.session.id });
  if (!item) notFound();
  const t = getDictionary(locale), a = t.auction;
  const minimum = item.version ? item.price + item.step : item.opening;
  const money = (cents: number) => formatMoney(cents, item.currency, locale);
  const time = (date: string) => auctionTime(date, locale);
  const open = !item.outcome && item.remaining > 0;
  return <ShopThemeSurface theme={shop.theme} className="pb-16">
    <div className="mx-auto max-w-5xl px-4 pt-6">
      <Link className="inline-flex max-w-full items-center gap-2 text-sm text-muted-foreground hover:text-foreground"
        href={shopHref(normalizeHandle(handle))}>
        <ArrowLeft aria-hidden className="size-4 shrink-0" /><span className="wrap-anywhere">{shop.displayName}</span>
      </Link>
      <div className="mt-5 grid grid-cols-1 items-start gap-6 md:grid-cols-2">
        <ArtImage src={item.url} alt={item.title} className="w-full md:sticky md:top-24 [&>img]:object-contain" />
        <div className="min-w-0 space-y-5 wrap-anywhere">
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <Badge><Gavel aria-hidden />{a.title}</Badge>
            <Badge variant="secondary">{t.sale[item.kind]}</Badge>
            {item.extended && <Badge variant="outline">{a.extended}</Badge>}
          </div>
          <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">{item.title}</h1>
          <Card className="gap-3 p-4 text-sm sm:p-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span>{item.version ? a.price : a.start} · {fill(a.count, { n: item.version })}</span>
              {open && <RefreshPrice />}
            </div>
            <p className="text-3xl font-semibold text-primary tabular-nums">{money(item.price)}</p>
            <div className="flex flex-wrap gap-x-4 gap-y-1 text-muted-foreground">
              {item.version > 0 && <span>{a.start} · {money(item.opening)}</span>}
              <span>{a.step} · {money(item.step)}</span>
            </div>
            <div className="space-y-1 border-t pt-3">
              {item.outcome ? <p className="font-semibold">{item.released ? a.released : item.code ? a.winner : a[item.outcome]}</p> :
                <AuctionClock id={id} remaining={item.remaining} watch />}
              <p>{fill(a.timing, { when: time(item.ends) })}</p>
              {item.extended && <p className="text-muted-foreground">{fill(a.original, { when: time(item.original) })}</p>}
            </div>
            {open && item.leading && <p role="status" className="font-semibold text-primary">{a.leading}</p>}
            {item.code && <Button asChild><Link href={orderRequestHref(item.code)}>{a.order}</Link></Button>}
            {item.owner && <Button variant="outline" asChild><Link href="/listings">{a.studio}</Link></Button>}
          </Card>
          <p className="whitespace-pre-wrap">{item.description}</p>
          <p className="text-sm text-muted-foreground">{fill(t.sale.timing, { n: item.days })} {item.kind === "ych" && a.ych}</p>
          <Card className="gap-3 p-4 text-sm sm:p-5">
            <h2 className="font-semibold">{t.sale.rights}</h2>
            <p className="whitespace-pre-wrap">{item.rights}</p>
            {!!item.terms.length && <>
              <h2 className="border-t pt-3 font-semibold">{t.creator.tosTitle}</h2>
              <ul className="list-disc space-y-1 ps-5">{item.terms.map((term, i) => <li key={i} className="whitespace-pre-wrap">{term}</li>)}</ul>
            </>}
            <AuctionRules t={t} />
            {open && !item.owner && !item.leading && (minimum > MAX_BID * 100 ? <p>{a.limit}</p> : session ?
              <BidForm key={id + ":" + item.version} id={id} version={item.version} minimum={minimum / 100} currency={item.currency} /> :
              <Button asChild><Link href={dynamicHref(`/sign-in?next=${encodeURIComponent(canonical)}`)}>{a.signIn}</Link></Button>)}
          </Card>
          {item.history.length > 0 && <section>
            <h2 className="mb-2 font-semibold">{a.recent}</h2>
            <ol className="divide-y text-sm">{item.history.map((row, n) => <li key={row.amount} className="flex flex-wrap items-center justify-between gap-2 py-2">
              <span className="tabular-nums">{money(row.amount)} {row.mine && <Badge variant="secondary">{a.yours}</Badge>}</span>
              <span className="text-xs text-muted-foreground">#{item.version - n} · {time(row.at)}</span>
            </li>)}</ol>
          </section>}
          {session && <ReportForm id={id} />}
        </div>
      </div>
    </div>
  </ShopThemeSurface>;
}
