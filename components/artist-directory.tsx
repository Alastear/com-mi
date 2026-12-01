import Link from "next/link";
import { ArrowUpRight } from "lucide-react";
import { ArtAvatar, ArtImage } from "@/components/art-image";
import { ShopStatusPill } from "@/components/status-pill";
import type { listPublicShops } from "@/lib/queries/creator";
import { shopHref } from "@/lib/routes";
import { formatMoney } from "@/lib/format";
import type { Locale } from "@/lib/i18n/config";
import { getDictionary } from "@/lib/i18n/dictionaries";
import type { ShopStatus } from "@/lib/types";

export function ArtistDirectory({ shops, locale }: { shops: Awaited<ReturnType<typeof listPublicShops>>; locale: Locale }) {
  const t = getDictionary(locale);
  return (
    <ul className="grid items-start gap-x-6 gap-y-7 sm:grid-cols-2 lg:grid-cols-3">
      {shops.map((shop) => {
        const handle = shop.user.handle;
        if (!handle) return null;
        const service = shop.services[0];
        const work = shop.portfolio.find(({ media }) => media?.posterUrl || media?.contentType?.startsWith("image/"));
        const cover = work?.media?.posterUrl ?? work?.media?.url ?? shop.banner?.url ?? service?.cover?.url;
        return (
          <li key={shop.id} className="min-w-0">
            <Link href={shopHref(handle)} className="group flex flex-col rounded-lg border bg-card transition-colors hover:border-primary/60">
              {cover && <ArtImage src={cover} alt={work?.title ?? ""} ratio={1.85} rounded={false} className="rounded-t-lg" />}
              <div className="flex flex-1 flex-col gap-3 p-4 sm:p-5">
                <div className="flex items-center gap-3">
                  <ArtAvatar src={shop.avatar?.url} alt={shop.displayName} className="size-10" />
                  <div className="min-w-0 flex-1">
                    <h3 className="truncate text-base font-semibold group-hover:text-primary">{shop.displayName}</h3>
                    <p className="truncate text-xs text-muted-foreground">@{handle}</p>
                  </div>
                  <ArrowUpRight aria-hidden className="size-4 text-muted-foreground" />
                </div>
                {shop.tagline && <p className="line-clamp-2 text-sm text-muted-foreground">{shop.tagline}</p>}
                <div className="mt-auto space-y-2 border-t pt-3">
                  <ShopStatusPill status={shop.status as ShopStatus} />
                  {service && <p className="text-sm text-muted-foreground">
                    {service.title} · {t.common.from} <span className="tabular text-foreground">{formatMoney(service.basePriceCents + (service.tiers[0]?.priceDeltaCents ?? 0), shop.currency, locale)}</span>
                  </p>}
                </div>
              </div>
            </Link>
          </li>
        );
      })}
    </ul>
  );
}
