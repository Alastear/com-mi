import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft, Clock } from "lucide-react";
import { ArtImage } from "@/components/art-image";
import { ShopThemeSurface } from "@/components/shop-theme-surface";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { getSession } from "@/lib/auth-guard";
import { normalizeHandle, redirectToCanonicalHandle } from "@/lib/canonical";
import { formatMoney } from "@/lib/format";
import { getLocale } from "@/lib/i18n/server";
import { fill, getDictionary } from "@/lib/i18n/dictionaries";
import { HOLD_HOURS } from "@/lib/listings/rules";
import { currentOffer, listingsReady, priorOrder } from "@/lib/listings/server";
import { getShopByHandle } from "@/lib/queries/creator";
import { dynamicHref, listingHref, orderRequestHref, shopHref } from "@/lib/routes";
import { Checkout } from "./checkout";

export const metadata = { robots: { index: false, follow: false } };

export default async function ListingPage({ params }: { params: Promise<{ handle: string; id: string }> }) {
  const { handle, id } = await params;
  if (!/^lst_[0-9A-HJKMNP-TV-Z]{22}$/.test(id)) notFound();
  const canonical = listingHref(normalizeHandle(handle), id);
  redirectToCanonicalHandle(handle, canonical);
  const [ready, shop, session, locale] = await Promise.all([listingsReady(), getShopByHandle(handle), getSession(), getLocale()]);
  if (!ready || !shop?.isPublished || shop.status !== "open") notFound();
  const item = await currentOffer(id);
  if (!item || item.page !== shop.id) notFound();
  const mine = session?.user.id === item.owner;
  const previous = session && !mine ? await priorOrder({ userId: session.user.id, sessionId: session.session.id }, id) : null;
  const t = getDictionary(locale);
  const s = t.sale;
  return <ShopThemeSurface theme={shop.theme} className="pb-16">
    <div className="mx-auto max-w-5xl px-4 pt-6">
      <Link className="inline-flex max-w-full items-center gap-2 text-sm text-muted-foreground hover:text-foreground" href={shopHref(item.handle)}>
        <ArrowLeft aria-hidden className="size-4 shrink-0" /><span className="wrap-anywhere">{shop.displayName}</span>
      </Link>
      <div className="mt-5 grid grid-cols-1 items-start gap-6 md:grid-cols-2">
        <ArtImage src={item.url} alt={item.title} className="w-full md:sticky md:top-24 [&>img]:object-contain" />
        <div className="min-w-0 space-y-5 wrap-anywhere">
          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <Badge variant="secondary">{s[item.kind]}</Badge>
              {item.available ? fill(s.available, { free: item.available, total: item.slots }) : s.held}
            </div>
            <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">{item.title}</h1>
            <p className="text-xl font-semibold text-primary tabular-nums">{formatMoney(item.price_cents, item.currency, locale)}</p>
            <p className="flex items-center gap-2 text-sm text-muted-foreground">
              <Clock aria-hidden className="size-4 shrink-0" />{fill(s.timing, { n: item.delivery_days })}
            </p>
          </div>
          <p className="whitespace-pre-wrap">{item.description}</p>
          <Card className="gap-3 p-4 text-sm sm:p-5">
            <h2 className="font-semibold">{s.rights}</h2>
            <p className="whitespace-pre-wrap">{item.rights}</p>
            {item.tos.length > 0 && <>
              <h2 className="border-t pt-3 font-semibold">{t.creator.tosTitle}</h2>
              <ul className="list-disc space-y-1 ps-5">{item.tos.map((term, n) => <li key={n} className="whitespace-pre-wrap">{term}</li>)}</ul>
            </>}
            <p className="rounded-lg bg-muted/60 p-3">{fill(s.policy, { n: HOLD_HOURS })}</p>
            {mine ? <Button asChild variant="outline"><Link href="/listings">{s.edit}</Link></Button>
              : previous ? <Button asChild><Link href={orderRequestHref(previous)}>{s.order}</Link></Button>
              : !item.available ? <p role="status">{s.held}</p>
              : !session ? <Button asChild><Link href={dynamicHref(`/sign-in?next=${encodeURIComponent(canonical)}`)}>{s.signIn}</Link></Button>
              : <Checkout key={`${id}:${item.revision}:${item.terms}`} id={id} revision={item.revision} terms={item.terms}
                  ych={item.kind === "ych"} request={crypto.randomUUID()} />}
          </Card>
        </div>
      </div>
    </div>
  </ShopThemeSurface>;
}
