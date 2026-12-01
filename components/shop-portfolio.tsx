import Link from "next/link";
import { ArrowUpRight, Expand } from "lucide-react";
import { ArtMedia } from "@/components/art-media";
import type { getShopByHandle } from "@/lib/queries/creator";
import { serviceHref } from "@/lib/routes";
import type { Dictionary } from "@/lib/i18n/dictionaries";

type Shop = NonNullable<Awaited<ReturnType<typeof getShopByHandle>>>;

export function ShopPortfolio({ shop, handle, t }: { shop: Shop; handle: string; t: Dictionary }) {
  return (
    <section id="portfolio" aria-labelledby="portfolio-title" className="scroll-mt-20 border-t pt-6">
      <h2 id="portfolio-title" className="text-2xl font-semibold tracking-tight">{t.creator.portfolioTitle}</h2>
      <div className="masonry mt-5 columns-2 sm:columns-3 lg:columns-4">
        {shop.portfolio.map((p) => {
          const m = p.media;
          const isVideo = m?.contentType?.startsWith("video/");
          const service = shop.services.find((s) => s.id === p.linkedServiceId);
          const media = <ArtMedia alt={p.title || t.creator.portfolioTitle}
            ratio={m?.width && m.height ? m.width / m.height : p.embedRef ? 16 / 9 : 1}
            posterUrl={m?.posterUrl ?? (isVideo ? null : m?.url)}
            videoUrl={isVideo ? m?.url : null} embedRef={p.embedRef} durationSeconds={m?.durationSeconds} />;
          return (
            <figure key={p.id} className="group">
              {m?.url && !isVideo && !p.embedRef ? (
                <a href={m.url} target="_blank" rel="noopener noreferrer" className="group/image relative block cursor-zoom-in rounded-lg"
                  aria-label={`${t.studio.fullImage}${p.title ? `: ${p.title}` : ""}`}>
                  {media}
                  <Expand aria-hidden className="absolute right-2 bottom-2 size-7 rounded-md bg-card/90 p-1.5 [@media(hover:hover)]:opacity-0 group-hover/image:opacity-100 group-focus-visible/image:opacity-100" />
                </a>
              ) : media}
              {(p.title || service) && <figcaption className="mt-1 break-words text-sm">
                {p.title && <span>{p.title}</span>}
                {service && <Link href={serviceHref(handle, service.slug)} className="flex min-h-10 items-center gap-1.5 text-xs text-primary hover:underline">
                  {service.title}<ArrowUpRight aria-hidden className="size-3.5 shrink-0" />
                </Link>}
              </figcaption>}
            </figure>
          );
        })}
      </div>
    </section>
  );
}
