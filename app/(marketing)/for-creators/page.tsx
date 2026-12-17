import Link from "next/link";
import { ArrowRight, ArrowUpRight, Images, ListChecks, Wallet } from "lucide-react";
import { Button } from "@/components/ui/button";
import { getSession } from "@/lib/auth-guard";
import { getLocale } from "@/lib/i18n/server";
import { getDictionary } from "@/lib/i18n/dictionaries";
import { DEMO_HANDLE } from "@/lib/site";
import { shopHref } from "@/lib/routes";

export async function generateMetadata() {
  const t = getDictionary(await getLocale());
  return { title: t.nav.forCreators, description: t.studio.intro };
}

export default async function ForCreatorsPage() {
  const [locale, session] = await Promise.all([getLocale(), getSession()]);
  const t = getDictionary(locale);
  const features = [
    { icon: Images, title: t.studio.portfolio, body: t.studio.portfolioHint },
    { icon: ListChecks, title: t.studio.menu, body: t.studio.menuHint },
    { icon: Wallet, title: t.studio.work, body: t.studio.workHint },
  ];
  return (
    <div className="page-width py-12 sm:py-20">
      <div className="grid gap-10 lg:grid-cols-[1.15fr_1fr] lg:items-center lg:gap-20">
        <div>
          <p className="section-label">{t.nav.forCreators}</p>
          <h1 className="index-title mt-4">{t.studio.title}<span className="block text-primary">{t.studio.accent}</span></h1>
          <p className="mt-5 max-w-lg text-base text-muted-foreground">{t.studio.intro}</p>
          <div className="mt-7 flex flex-wrap gap-2">
            <Button asChild size="lg"><Link href={session?.user.handle ? "/dashboard" : "/onboarding"}>
              {session?.user.handle ? t.nav.creatorArea : t.landing.heroCta}<ArrowRight aria-hidden />
            </Link></Button>
            <Button asChild size="lg" variant="outline"><Link href={shopHref(DEMO_HANDLE)}>{t.landing.heroCtaSecondary}</Link></Button>
          </div>
        </div>
        <ul className="glass-panel divide-y rounded-2xl border px-5 sm:px-7">
          {features.map(({ icon: Icon, title, body }) => <li key={title} className="flex items-start gap-4 py-5 sm:py-6">
            <Icon aria-hidden className="mt-1 size-6 shrink-0 text-primary" strokeWidth={1.5} />
            <div><h2 className="text-lg font-semibold">{title}</h2><p className="mt-1 text-sm text-muted-foreground">{body}</p></div>
          </li>)}
        </ul>
      </div>
      <div className="mt-12 flex flex-wrap items-center justify-between gap-3 border-t pt-5 sm:mt-20">
        <p className="text-sm text-muted-foreground">{t.landing.heroNote}</p>
        <Link href="/pricing" className="inline-flex min-h-11 items-center gap-2 text-sm font-medium hover:text-primary">{t.studio.plans}<ArrowUpRight aria-hidden className="size-4" /></Link>
      </div>
    </div>
  );
}
