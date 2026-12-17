import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Clock, Eye, ExternalLink } from "lucide-react";
import { isSafeSocialUrl } from "@/lib/shop/socials";
import { ArtAvatar, ArtImage } from "@/components/art-image";
import { ShopPortfolio } from "@/components/shop-portfolio";
import { ShopThemeSurface } from "@/components/shop-theme-surface";
import { ShopStatusPill } from "@/components/status-pill";
import { CopyLinkButton } from "@/components/copy-link-button";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Separator } from "@/components/ui/separator";
import { getShopByHandle } from "@/lib/queries/creator";
import { getSession } from "@/lib/auth-guard";
import { auctionHref, listingHref, serviceHref, shopHref } from "@/lib/routes";
import { publicAuctions } from "@/lib/auctions/server";
import { publicListings } from "@/lib/listings/server";
import { publicWaitlist } from "@/lib/waitlist/server";
import { auctionTime, formatMoney } from "@/lib/format";
import { getLocale } from "@/lib/i18n/server";
import { fill, getDictionary } from "@/lib/i18n/dictionaries";
import { shopUrl } from "@/lib/site";
import { normalizeHandle, redirectToCanonicalHandle } from "@/lib/canonical";
import { openSlotsToShow } from "@/lib/shop/slots";
import { getShopReputation } from "@/lib/queries/reputation";
import { summarizeTrackRecord } from "@/lib/reputation/track-record";
import { ShopReviews, ShopTrackRecord } from "@/components/shop-reputation";
import type { ShopStatus } from "@/lib/types";
import { shareMetadata } from "@/lib/shop/share-metadata";
import { publicShopCreditHidden } from "@/lib/shop/appearance-server";

type Props = { params: Promise<{ handle: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { handle } = await params;
  const shop = await getShopByHandle(handle);
  if (!shop?.isPublished) return { title: "404", robots: { index: false, follow: false } };
  return shareMetadata({
    title: `${shop.displayName} (@${shop.owner.handle})`,
    description: shop.tagline,
    path: shopHref(shop.owner.handle ?? normalizeHandle(handle)),
    avatar: shop.avatar,
    ownerImage: shop.owner.image,
    noIndex: shop.isDemo,
  });
}

export default async function CreatorPage({ params }: Props) {
  const { handle } = await params;
  // ต้องอยู่ในตัวหน้า ไม่ใช่ generateMetadata — redirect จาก metadata ไม่มีผลกับ response
  redirectToCanonicalHandle(handle, shopHref(normalizeHandle(handle)));

  const shop = await getShopByHandle(handle);
  if (!shop) notFound();

  const locale = await getLocale();
  const t = getDictionary(locale);

  /**
   * ร้านที่ยังไม่กด publish: เจ้าของเห็น preview พร้อมแถบเตือน คนอื่นเห็น 404
   * (docs/04-ux-and-ia.md §6 — หน้าที่มักลืมแต่ต้องมี)
   */
  /**
   * ประวัติร้านยิงพร้อมกับ session — ไม่ขึ้นต่อกัน รอทีละตัวคือเสีย round trip เปล่า ๆ
   * ร้านที่ยังไม่เผยแพร่แล้วคนดูไม่ใช่เจ้าของ ผลนี้ถูกทิ้งไป — คิวรีเดียวที่ถูก ไม่คุ้มจะรอ session ก่อน
   */
  const [session, reputation, hideCredit, queue, listings, auctions] = await Promise.all([
    getSession(), getShopReputation(shop.id), publicShopCreditHidden(shop),
    shop.status === "waitlist" ? publicWaitlist(shop.id) : null,
    shop.status === "open" && shop.isPublished && !shop.isDemo ? publicListings(shop.id) : [],
    shop.status === "open" && shop.isPublished && !shop.isDemo ? publicAuctions(shop.id) : [],
  ]);
  const isOwner = session?.user.id === shop.userId;
  if (!shop.isPublished && !isOwner) notFound();
  const trackRecord = summarizeTrackRecord(reputation.raw);

  const ownerHandle = shop.owner.handle ?? handle;
  const avatarSrc = shop.avatar?.url || shop.owner.image || null;
  const hasServices = shop.services.length > 0;
  const openSlots = openSlotsToShow(shop.status as ShopStatus, shop.slotsTotal);
  const days = shop.services.map((s) => s.deliveryDays);
  const shortest = Math.min(...days);
  const longest = Math.max(...days);

  return (
    <ShopThemeSurface theme={shop.theme} className="pb-20">
      {!shop.isPublished && isOwner ? (
        <div className="border-b border-warning/30 bg-warning/10">
          <div className="mx-auto flex w-full max-w-6xl flex-wrap items-center gap-3 px-4 py-2.5 text-sm">
            <Eye className="size-4 shrink-0 text-warning" />
            <span className="text-warning">{t.shop.unpublishedNotice}</span>
            <Button asChild size="sm" variant="outline" className="ml-auto">
              <Link href="/shop">{t.shop.publishCta}</Link>
            </Button>
          </div>
        </div>
      ) : null}

      <div className="page-width pt-7 sm:pt-10">
        {shop.banner?.url && <ArtImage src={shop.banner.url} alt="" ratio={null} className="mb-6 h-32 w-full sm:h-52 lg:h-60" />}
        <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
          <ArtAvatar src={avatarSrc} alt={shop.displayName} className="size-16 text-2xl sm:size-20" />
          <div className="min-w-0 flex-1">
            <h1 className="break-words text-2xl font-semibold tracking-tight sm:text-4xl">{shop.displayName}</h1>
            <p className="break-all text-sm text-muted-foreground">@{ownerHandle}{shop.isDemo && <> · {t.admin.demoShop}</>}</p>
          </div>
          <CopyLinkButton value={shopUrl(ownerHandle)} label={t.common.share} size="sm" />
        </div>

        {shop.tagline ? (
          <p className="mt-4 max-w-2xl text-muted-foreground">{shop.tagline}</p>
        ) : null}

        {/* สถานะร้าน — ข้อมูลชิ้นที่สำคัญที่สุดบนหน้านี้ ต้องอยู่สูงและอ่านง่าย */}
        <div className="mt-4 flex flex-wrap items-center gap-x-5 gap-y-2">
          <ShopStatusPill
            status={shop.status as ShopStatus}
            note={shop.statusNote || undefined}
          />
          {/*
            ตัวเลขที่ครีเอเตอร์ประกาศเอง ไม่ใช่ยอดคงเหลือ — ห้ามกลับไปเขียนว่า "เหลือ"
            จนกว่าจะมีระบบหักช่องจริง (เหตุผลเต็มอยู่ที่ lib/shop/slots.ts)
          */}
          {openSlots !== null ? (
            <span className="tabular text-sm text-muted-foreground">
              {fill(t.creator.slotsOpen, { n: openSlots })}
            </span>
          ) : null}
          {hasServices ? (
            <span className="tabular inline-flex items-center gap-1.5 text-sm text-muted-foreground">
              <Clock className="size-3.5" />
              {t.service.deliveryIn}{" "}
              {shortest === longest ? shortest : `${shortest}–${longest}`} {t.common.days}
            </span>
          ) : null}
        </div>

        {shop.socials.length > 0 ? (
          <ul className="mt-4 flex flex-wrap gap-2">
            {shop.socials.filter(s => isSafeSocialUrl(s.url)).map((s) => (
              <li key={s.platform}>
                <a
                  href={s.url}
                  target="_blank"
                  rel="noreferrer noopener nofollow"
                  className="inline-flex min-h-11 items-center gap-2 rounded-lg border bg-background px-3 py-2 text-sm font-medium transition-colors hover:bg-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                >
                  {s.platform}
                  <ExternalLink className="size-3.5 text-muted-foreground" aria-hidden="true" />
                </a>
              </li>
            ))}
          </ul>
        ) : null}

        <nav aria-label={shop.displayName} className="mt-5 flex flex-wrap gap-2">
          {shop.portfolio.length > 0 && <Button asChild variant="outline" size="sm"><a href="#portfolio">{t.creator.portfolioTitle}</a></Button>}
          {hasServices && <Button asChild size="sm"><a href="#menu">{t.creator.viewMenu}</a></Button>}
          {listings.length > 0 && <Button asChild variant="outline" size="sm"><a href="#listings">{t.nav.listings}</a></Button>}
          {auctions.length > 0 && <Button asChild variant="outline" size="sm"><a href="#auctions">{t.auction.title}</a></Button>}
          {(shop.about || shop.tos.length > 0) && <Button asChild variant="ghost" size="sm"><a href="#terms">{shop.tos.length ? t.creator.tosTitle : t.creator.aboutArtist}</a></Button>}
        </nav>

        {/*
          ประวัติร้านอยู่ก่อนเมนู — แพลตฟอร์มไม่ถือเงิน ลูกค้าต้องตัดสินใจว่าจะโอนให้ร้านนี้ไหม
          ก่อนจะเลือกเมนู ตัวเลขนี้คือสิ่งที่แทน escrow (นิยามอยู่ที่ lib/queries/reputation.ts)
        */}
        {shop.portfolio.length > 0 && <div className="mt-8"><ShopPortfolio shop={shop} handle={ownerHandle} t={t} /></div>}
        {(hasServices || listings.length > 0 || auctions.length > 0) && <ShopTrackRecord record={trackRecord} t={t} locale={locale} isOwner={isOwner} />}
        {auctions.length > 0 && <section id="auctions" className="mt-8 scroll-mt-20 border-t pt-6">
          <h2 className="text-xl font-semibold tracking-tight">{t.auction.live}</h2>
          <div className="mt-5 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {auctions.map(item => <Link key={item.id} href={auctionHref(ownerHandle, item.id)}
              className="group min-w-0 rounded-xl focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-ring">
              <Card className="h-full gap-3 p-3 transition-colors group-hover:border-primary/60">
                <ArtImage src={item.url} alt="" ratio={4 / 3} className="w-full" />
                <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                  <Badge variant="secondary">{t.sale[item.kind]}</Badge>
                  {fill(t.auction.count, { n: item.version })}
                  {item.extended && <Badge>{t.auction.extended}</Badge>}
                </div>
                <h3 className="font-semibold wrap-anywhere">{item.title}</h3>
                <p className="mt-auto flex flex-wrap items-center gap-x-2 text-sm">{item.version ? t.auction.price : t.auction.start}
                  <strong className="text-lg text-primary tabular-nums">{formatMoney(item.price, item.currency, locale)}</strong>
                </p>
                <p className="text-xs text-muted-foreground">{fill(t.auction.timing, { when: auctionTime(item.ends, locale) })}</p>
              </Card>
            </Link>)}
          </div>
        </section>}
        {listings.length > 0 && <section id="listings" className="mt-8 scroll-mt-20 border-t pt-6">
          <h2 className="text-xl font-semibold tracking-tight">{t.sale.heading}</h2>
          <div className="mt-5 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {listings.map(item => <Link key={item.id} href={listingHref(ownerHandle, item.id)}
              className="group min-w-0 rounded-xl focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-ring">
              <Card className="h-full gap-3 p-3 transition-colors group-hover:border-primary/60">
                <ArtImage src={item.url} alt="" ratio={4 / 3} className="w-full" />
                <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                  <Badge variant="secondary">{t.sale[item.kind]}</Badge>
                  {item.available ? fill(t.sale.available, { free: item.available, total: item.slots }) : t.sale.held}
                </div>
                <h3 className="font-semibold wrap-anywhere">{item.title}</h3>
                <p className="mt-auto text-lg font-semibold text-primary tabular-nums">{formatMoney(item.price_cents, item.currency, locale)}</p>
              </Card>
            </Link>)}
          </div>
        </section>}
        {/* ── เมนูรับงาน ─────────────────────────────────── */}
        {(hasServices || isOwner) && <section id="menu" className="mt-8 scroll-mt-20 border-t pt-6">
          <h2 className="text-xl font-semibold tracking-tight">{t.creator.menuTitle}</h2>
          {queue && <p className="mt-2 text-sm text-muted-foreground">{queue.enabled ? t.waitlist.choose : t.waitlist.pausedBody}</p>}

          {hasServices ? (
            <div className="mt-5 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {shop.services.map((s) => {
                const cheapestDelta = s.tiers.length
                  ? Math.min(...s.tiers.map((x) => x.priceDeltaCents))
                  : 0;
                return (
                  <Card key={s.id} className="group gap-0 overflow-hidden p-0">
                    <Link href={serviceHref(ownerHandle, s.slug)} className="block">
                      {s.cover?.url && <ArtImage
                        src={s.cover.url}
                        alt=""
                        ratio={1.5}
                        rounded={false}
                      />}
                      <div className="p-4">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <h3 className="break-words text-lg leading-snug font-medium group-hover:text-primary">{s.title}</h3>
                          <Badge
                            variant={s.mode === "instant" ? "default" : "secondary"}
                            className="shrink-0 text-xs"
                          >
                            {queue ? queue.enabled ? t.waitlist.title : t.waitlist.paused : s.mode === "instant"
                              ? t.service.instantOrder
                              : t.service.customProposal}
                          </Badge>
                        </div>

                        {s.description ? (
                          <p className="mt-1.5 line-clamp-2 text-sm text-muted-foreground">
                            {s.description}
                          </p>
                        ) : null}

                        <div className="mt-3 flex items-end justify-between gap-2">
                          <div>
                            <p className="text-xs text-muted-foreground">
                              {t.service.startingAt}
                            </p>
                            <p className="tabular text-lg font-semibold">
                              {formatMoney(
                                s.basePriceCents + cheapestDelta,
                                shop.currency,
                                locale,
                              )}
                            </p>
                          </div>
                          <p className="tabular shrink-0 text-right text-xs text-muted-foreground">
                            {t.service.deliveryIn} {s.deliveryDays} {t.common.days}
                            <br />
                            {t.service.revisions} {s.revisionsIncluded} {t.service.times}
                          </p>
                        </div>
                      </div>
                    </Link>
                  </Card>
                );
              })}
            </div>
          ) : (
            <Card className="mt-5 items-center gap-3 p-10 text-center">
              <p className="text-sm text-muted-foreground">{t.shop.noServices}</p>
              <Button asChild size="sm"><Link href="/services">{t.service.addService}</Link></Button>
            </Card>
          )}
        </section>}

        {/* ── รีวิว ─────────────────────────────────────── */}
        {/* ไม่มีรีวิวเลยก็ไม่ต้องมีหัวข้อว่าง ๆ — การ์ดประวัติร้านบอกสถานะร้านใหม่ไว้แล้ว */}
        {reputation.reviews.length > 0 ? (
          <>
            <Separator className="my-10" />
            <ShopReviews
              reviews={reputation.reviews}
              total={reputation.raw.reviewCount}
              t={t}
              locale={locale}
            />
          </>
        ) : null}

        {/* ── เกี่ยวกับ + ข้อตกลง ────────────────────────── */}
        {shop.about || shop.tos.length > 0 ? (
          <>
            <Separator className="my-10" />
            <section id="terms" className="max-w-2xl scroll-mt-20">
              <h2 className="text-xl font-semibold tracking-tight">{shop.tos.length ? t.creator.tosTitle : t.creator.aboutArtist}</h2>
              <Card className="mt-5 p-5">
                {shop.about ? (
                  <p className="break-words text-sm leading-relaxed whitespace-pre-line text-muted-foreground">{shop.about}</p>
                ) : null}
                {shop.about && shop.tos.length > 0 ? <Separator className="my-4" /> : null}
                {shop.tos.length > 0 ? (
                  <ol className="space-y-2.5 text-sm">
                    {shop.tos.map((line, i) => (
                      <li key={i} className="flex gap-2.5">
                        <span className="tabular mt-0.5 grid size-5 shrink-0 place-items-center rounded-full bg-muted text-xs font-medium">
                          {i + 1}
                        </span>
                        <span className="leading-relaxed">{line}</span>
                      </li>
                    ))}
                  </ol>
                ) : null}
              </Card>
            </section>
          </>
        ) : null}

        {!hideCredit && <p className="mt-8 text-center text-xs text-muted-foreground">
          {t.creator.poweredBy}{" "}
          <Link href="/" className="underline underline-offset-2">
            {t.brand.name}
          </Link>
        </p>}
      </div>
    </ShopThemeSurface>
  );
}
