import Link from "next/link";
import { ArrowRight, ArrowUpRight, Box, Film, Layers2, PenTool, Search } from "lucide-react";
import { ArtistDirectory } from "@/components/artist-directory";
import { KineticRibbon } from "@/components/kinetic-ribbon";
import { Button } from "@/components/ui/button";
import { getLocale } from "@/lib/i18n/server";
import { getDictionary } from "@/lib/i18n/dictionaries";
import { listPublicShops } from "@/lib/queries/creator";
import { exploreHref } from "@/lib/shop/discovery";
import { shopHref } from "@/lib/routes";
import { DEMO_HANDLE } from "@/lib/site";

const disciplines = [
  { kind: "illustration", icon: PenTool },
  { kind: "design", icon: Layers2 },
  { kind: "animation", icon: Film },
  { kind: "model_3d", icon: Box },
] as const;

export default async function HomePage() {
  const [locale, shops] = await Promise.all([getLocale(), listPublicShops(6)]);
  const t = getDictionary(locale);
  return (
    <div className="page-width pb-12 sm:pb-20">
      <section className="grid grid-cols-[minmax(0,1fr)_40%] items-center gap-x-3 gap-y-3 pt-5 pb-9 sm:grid-cols-[1.1fr_1fr] sm:gap-x-8 sm:gap-y-5 sm:py-14 lg:gap-x-16 lg:py-16">
        <div className="contents sm:block">
          <p className="section-label">{t.index.label}</p>
          <h1 className="index-title col-span-2 row-start-2 sm:mt-4">
            {t.index.title}<span className="block text-primary">{t.index.accent}</span>
          </h1>
        </div>
        <KineticRibbon pauseLabel={t.index.pauseAnimation} className="col-start-2 row-start-1 w-full md:row-span-2" />
        <div className="col-span-2 max-w-xl md:col-span-1">
          <p className="text-base text-muted-foreground">{t.index.intro}</p>
          <form action="/explore" role="search" className="mt-5 flex items-center gap-2 rounded-lg border border-input bg-card p-1.5 focus-within:border-primary">
            <Search className="ml-2 size-4 shrink-0 text-muted-foreground" aria-hidden />
            <input type="search" name="q" maxLength={100} placeholder={t.home.searchPlaceholder} aria-label={t.home.searchPlaceholder}
              className="min-h-11 min-w-0 flex-1 bg-transparent text-base outline-none placeholder:text-muted-foreground" />
            <Button type="submit">{t.common.search}<ArrowRight className="hidden size-4 sm:block" aria-hidden /></Button>
          </form>
        </div>
      </section>

      <section className="border-y py-5 sm:py-6" aria-labelledby="disciplines">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h2 id="disciplines" className="font-medium">{t.index.categories}</h2>
          <Link href="/explore" className="inline-flex min-h-11 items-center gap-1.5 text-sm text-primary hover:underline">
            {t.index.allCategories}<ArrowRight className="size-4" aria-hidden />
          </Link>
        </div>
        <ul className="grid grid-cols-2 gap-px overflow-hidden rounded-lg border bg-border lg:grid-cols-4">
          {disciplines.map(({ kind, icon: Icon }) => (
            <li key={kind} className="min-w-0 bg-card">
              <Link href={exploreHref({ kind })} className="group flex h-full min-h-16 items-center gap-2 px-3 py-3 hover:bg-accent focus-visible:-outline-offset-3 sm:gap-3 sm:px-5">
                <Icon aria-hidden className="size-5 shrink-0 text-primary" strokeWidth={1.6} />
                <span className="flex-1 text-sm font-medium">{t.serviceKind[kind]}</span>
                <ArrowUpRight aria-hidden className="hidden size-4 shrink-0 text-muted-foreground group-hover:text-primary sm:block" />
              </Link>
            </li>
          ))}
        </ul>
      </section>

      <section className="pt-8 sm:pt-12" aria-labelledby="artists">
        <div className="mb-5 flex flex-wrap items-baseline justify-between gap-2">
          <h2 id="artists" className="text-2xl font-semibold tracking-tight sm:text-3xl">{t.index.studios}</h2>
          {shops.length > 0 && <Link href="/explore" className="inline-flex min-h-11 items-center gap-2 text-sm text-primary hover:underline">{t.common.viewAll}<ArrowRight aria-hidden className="size-4" /></Link>}
        </div>
        {shops.length ? <ArtistDirectory shops={shops} locale={locale} /> : (
          <div className="flex flex-wrap items-center justify-between gap-4 rounded-lg border bg-card px-5 py-6 sm:px-7">
            <p className="text-muted-foreground">{t.explore.empty}</p>
            <Link href={shopHref(DEMO_HANDLE)} className="inline-flex min-h-11 items-center gap-2 font-medium text-primary hover:underline">
              {t.landing.heroCtaSecondary}<ArrowUpRight aria-hidden className="size-4" />
            </Link>
          </div>
        )}
      </section>
      <div className="mt-8 flex flex-wrap items-center gap-x-5 gap-y-2 border-t pt-5">
        <span className="text-sm text-muted-foreground">{t.index.artistPrompt}</span>
        <Link href="/for-creators" className="inline-flex min-h-11 items-center gap-2 text-sm font-medium hover:text-primary">
          {t.nav.forCreators}<ArrowRight aria-hidden className="size-4" />
        </Link>
      </div>
    </div>
  );
}
