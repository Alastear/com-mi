import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft, Check } from "lucide-react";
import { ArtImage } from "@/components/art-image";
import { ServiceOrderFlow } from "@/components/service-order-flow";
import { ShopThemeSurface } from "@/components/shop-theme-surface";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { ShopStatusPill } from "@/components/status-pill";
import { Separator } from "@/components/ui/separator";
import { getServiceBySlug } from "@/lib/queries/creator";
import { getSession } from "@/lib/auth-guard";
import { dynamicHref, serviceHref, shopHref } from "@/lib/routes";
import { assertCanAcceptNewOrder } from "@/lib/orders/new-order";
import { formatMoney } from "@/lib/format";
import { cn } from "@/lib/utils";
import type { ShopStatus } from "@/lib/types";
import { normalizeHandle, redirectToCanonicalHandle } from "@/lib/canonical";
import { getLocale } from "@/lib/i18n/server";
import { getDictionary } from "@/lib/i18n/dictionaries";
import { shareMetadata } from "@/lib/shop/share-metadata";
import { readOrderBrief } from "@/lib/briefs/server";
import { referenceIntake } from "@/lib/references/server";
import { clientWaitlist } from "@/lib/waitlist/server";
import { outboxMode } from "@/lib/notifications/outbox/policy";
import { WaitlistCard } from "@/components/waitlist";

type Props = { params: Promise<{ handle: string; slug: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { handle, slug } = await params;
  const found = await getServiceBySlug(handle, slug);
  if (!found?.shop.isPublished) return { title: "404", robots: { index: false, follow: false } };
  return shareMetadata({
    title: `${found.service.title} — ${found.shop.displayName}`,
    description: found.service.description,
    path: serviceHref(found.shop.owner.handle ?? normalizeHandle(handle), encodeURIComponent(found.service.slug)),
    cover: found.service.cover,
    avatar: found.shop.avatar,
    ownerImage: found.shop.owner.image,
    noIndex: found.shop.isDemo,
  });
}

export default async function ServicePage({ params }: Props) {
  const { handle, slug } = await params;
  // เข้ารหัส slug กลับก่อนประกอบเป็นเป้าหมาย redirect — header `Location` รับ ASCII เท่านั้น
  // ถ้าใส่ "วาดภาพครึ่งตัว" ดิบ ๆ ลงไป Node จะโยน ERR_INVALID_CHAR แล้วหน้าพังเป็น 500
  redirectToCanonicalHandle(
    handle,
    serviceHref(normalizeHandle(handle), encodeURIComponent(decodeSlug(slug))),
  );

  const found = await getServiceBySlug(handle, slug);
  if (!found) notFound();

  const { shop, service } = found;

  // ร้านที่ยังไม่เผยแพร่: เจ้าของดูได้ คนอื่นเห็น 404 (เหมือนหน้าร้าน)
  const session = await getSession();
  if (!shop.isPublished && session?.user.id !== shop.userId) notFound();

  const locale = await getLocale();
  const t = getDictionary(locale);
  const gate = assertCanAcceptNewOrder({ page: shop, owner: shop.owner, clientUserId: session?.user.id });
  const [queue] = gate.ok && shop.status === "waitlist" ? await clientWaitlist(
    session ? { userId: session.user.id, sessionId: session.session.id } : null,
    { shop: shop.id, service: service.id },
  ) : [];
  const showForm = !queue || !!queue.invitation;
  const [brief,references] = gate.ok && showForm ? await Promise.all([
    readOrderBrief(shop.userId, shop.id, service.id, t).then(v => v.shown).catch(() => null),
    referenceIntake(service.id).catch(() => ({enabled:false,files:[]})),
  ]) : [null,{enabled:false,files:[]}];
  const cover = service.cover?.url ?? (service.tiers.length === 1 ? service.tiers[0].preview?.url : null);
  const minimum = service.basePriceCents + (service.tiers.length ? Math.min(...service.tiers.map((tier) => tier.priceDeltaCents)) : 0);

  return (
    <>
      <ShopThemeSurface theme={shop.theme}>
        <div className="page-width pt-8 pb-10 lg:pt-12">
          <Link href={shopHref(shop.owner.handle ?? handle)}
            className="inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground">
            <ArrowLeft className="size-3.5" />
            {shop.displayName}
          </Link>
          <div className={cn("mt-5 grid min-w-0 gap-6", cover && "md:grid-cols-2 md:items-start")}>
            {cover && <ArtImage src={cover} alt={service.title} ratio={1.6} className="w-full" />}
            <div>
              <ShopStatusPill status={shop.status as ShopStatus} />
              <h1 className="mt-2 break-words text-3xl font-semibold tracking-tight sm:text-4xl">{service.title}</h1>
              <p className="tabular mt-2 text-sm">{t.common.from} {formatMoney(minimum, shop.currency, locale)} · {service.deliveryDays} {t.common.days}</p>
              {service.description && <p className="mt-3 leading-relaxed text-muted-foreground">{service.description}</p>}
              {service.includes.length > 0 && (
                <Card className="mt-6 gap-3 p-5">
                  <p className="text-sm font-medium">{t.service.whatYouGet}</p>
                  <ul className="space-y-2 text-sm">
                    {service.includes.map((line) => (
                      <li key={line} className="flex gap-2.5">
                        <Check className="mt-0.5 size-4 shrink-0 text-success" />
                        <span>{line}</span>
                      </li>
                    ))}
                  </ul>
                </Card>
              )}
            </div>
          </div>
        </div>
      </ShopThemeSurface>

      <div className="page-width pb-8 lg:pb-12">
        <Separator className="mb-10" />
        {queue && <WaitlistCard key={queue.entry ?? session?.user.id ?? "guest"} row={queue}
          userId={session?.user.id} sandbox={outboxMode() === "sandbox"} />}
        {gate.ok ? showForm && (brief ? <ServiceOrderFlow key={`${service.id}:${session?.user.id ?? "guest"}:${queue?.invitation ?? ""}`}
          service={service} initialBrief={brief} initialReferences={references} waitlist={queue?.invitation ?? undefined}
          shop={{ owner: { handle: shop.owner.handle }, currency: shop.currency, tos: shop.tos }} signedIn={Boolean(session)} /> :
          <p role="status">{t.forms.briefUnavailable}</p>) :
          <div className="flex flex-wrap items-center gap-3">
            {gate.error === "own_shop" ? <Button asChild><Link href={dynamicHref(`/services/${service.id}`)}>{t.studio.editService}</Link></Button> :
              <><p className="text-muted-foreground">{t.orderError.shopClosed}</p><Button asChild variant="outline"><Link href="/explore">{t.nav.explore}</Link></Button></>}
          </div>}
      </div>
    </>
  );
}

/** slug ภาษาไทยมาเป็น %E0%B8%… — ต้องถอดก่อนประกอบ URL ใหม่ ไม่งั้นโดนเข้ารหัสซ้อน */
function decodeSlug(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}
