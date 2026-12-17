import Link from "next/link";
import { ArrowLeft, ArrowRight, Search } from "lucide-react";
import { ArtistDirectory } from "@/components/artist-directory";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { FormSelect } from "@/components/ui/select";
import { listPublicShops } from "@/lib/queries/creator";
import { exploreHref, PAGE_SIZE, readDiscovery } from "@/lib/shop/discovery";
import { shopHref } from "@/lib/routes";
import { DEMO_HANDLE } from "@/lib/site";
import { getLocale } from "@/lib/i18n/server";
import { fill, getDictionary } from "@/lib/i18n/dictionaries";
import { SERVICE_KINDS } from "@/lib/types";

export async function generateMetadata() {
  const t = getDictionary(await getLocale());
  return { title: t.nav.explore, description: t.index.intro };
}

export default async function ExplorePage({ searchParams }: PageProps<"/explore">) {
  const [sp, locale] = await Promise.all([searchParams, getLocale()]);
  const { page, ...filters } = readDiscovery(sp);
  const { q, kind, open } = filters;
  const filtered = Boolean(q || kind || open);
  const t = getDictionary(locale);
  const rows = await listPublicShops(PAGE_SIZE + 1, filters, (page - 1) * PAGE_SIZE);
  const shops = rows.slice(0, PAGE_SIZE);
  const more = rows.length > PAGE_SIZE;
  return (
    <div className="page-width py-10 sm:py-14">
      <p className="section-label">{t.index.label}</p>
      <h1 className="mt-3 text-4xl font-semibold tracking-tight sm:text-5xl">{t.nav.explore}</h1>
      <form key={exploreHref(filters)} action="/explore" role="search" className="glass-panel glass-frost mt-7 flex flex-wrap items-center gap-3 rounded-xl border p-4">
        <div className="relative w-full min-w-0 sm:w-auto sm:min-w-52 sm:flex-1">
          <Search aria-hidden className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input type="search" name="q" defaultValue={q} maxLength={100} placeholder={t.home.searchPlaceholder} aria-label={t.home.searchPlaceholder} className="bg-card pl-10" />
        </div>
        <FormSelect name="kind" aria-label={t.index.categories} defaultValue={kind ?? ""} className="min-w-40"
          options={[{ value: "", label: t.index.allCategories }, ...SERVICE_KINDS.map(value => ({ value, label: t.serviceKind[value] }))]} />
        <label className="inline-flex min-h-11 cursor-pointer items-center gap-2 text-sm">
          <input type="checkbox" name="open" value="1" defaultChecked={open} className="size-4 accent-primary" />
          {t.index.openOnly}
        </label>
        <Button type="submit" className="max-sm:flex-1">{t.common.search}</Button>
        {filtered && <Button variant="ghost" asChild><Link href="/explore">{t.explore.clearFilters}</Link></Button>}
      </form>

      {shops.length > 0 ? (
        <section aria-labelledby="explore-results" className="mt-6">
          <h2 id="explore-results" className="sr-only">{t.index.studios}</h2>
          <p className="mb-4 text-sm text-muted-foreground">{more || page > 1 ? fill(t.index.page, { n: page }) : fill(t.explore.count, { n: shops.length })}</p>
          <ArtistDirectory shops={shops} locale={locale} />
        </section>
      ) : (
        <div className="py-14 text-center sm:py-20">
          <Search aria-hidden className="mx-auto mb-4 size-7 text-muted-foreground" strokeWidth={1.4} />
          <h2 className="text-xl font-medium">{filtered || page > 1 ? t.explore.noMatch : t.explore.empty}</h2>
          <div className="mt-4 flex flex-wrap justify-center gap-2">
            {page > 1 ? <Button asChild variant="outline"><Link href={exploreHref(filters)}>{t.index.firstPage}</Link></Button>
              : filtered ? <p className="text-sm text-muted-foreground">{t.explore.noMatchHint}</p> : <>
                <Button asChild variant="outline"><Link href={shopHref(DEMO_HANDLE)}>{t.landing.heroCtaSecondary}</Link></Button>
                <Button asChild variant="ghost"><Link href="/for-creators">{t.nav.forCreators}</Link></Button>
              </>}
          </div>
        </div>
      )}
      {(page > 1 || more) && <nav aria-label={t.index.pages} className="mt-7 flex flex-wrap justify-between gap-3 border-t pt-4">
        {page > 1 && <Button asChild variant="outline"><Link href={exploreHref(filters, page - 1)} rel="prev"><ArrowLeft aria-hidden />{t.common.back}</Link></Button>}
        {more && <Button asChild variant="outline" className="ml-auto"><Link href={exploreHref(filters, page + 1)} rel="next">{t.common.next}<ArrowRight aria-hidden /></Link></Button>}
      </nav>}
    </div>
  );
}
