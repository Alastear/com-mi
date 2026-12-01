import Link from "next/link";
import { Disclosure } from "@/components/disclosure";
import { LockedFeature } from "@/components/locked-feature";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ownActivityReport } from "@/lib/analytics/queries";
import { REPORT_PERIODS, REPORT_ZONE } from "@/lib/analytics/range";
import { fill, getDictionary } from "@/lib/i18n/dictionaries";
import { getLocale } from "@/lib/i18n/server";
import { intlLocale } from "@/lib/format";
import { ReportBody } from "./report-body";

export default async function AnalyticsPage({ searchParams }: PageProps<"/analytics">) {
  const [locale, params] = await Promise.all([getLocale(), searchParams]);
  const t = getDictionary(locale).analytics;
  const result = await ownActivityReport(params);
  if (!result) return <LockedFeature feature="analytics" />;
  const { today, range, report } = result;
  const date = new Intl.DateTimeFormat(intlLocale(locale), { dateStyle: "medium", timeZone: REPORT_ZONE });
  return (
    <div className="mx-auto w-full max-w-5xl space-y-6 px-4 py-6 sm:px-6 lg:py-8">
      <header>
        <h1 className="text-2xl font-semibold tracking-tight">{t.title}</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          {range && `${date.formatRange(new Date(range.from), new Date(range.to))} · `}{t.zone}
        </p>
      </header>
      <section aria-label={t.range} className="space-y-2">
        <nav className="flex flex-wrap gap-2" aria-label={t.range}>
          {REPORT_PERIODS.map(n => <Button key={n} asChild variant={range?.period === n ? "default" : "outline"}>
            <Link href={{ pathname: "/analytics", query: { days: n } }} prefetch={false} aria-current={range?.period === n ? "page" : undefined}>{fill(t.days, { n })}</Link>
          </Button>)}
        </nav>
        <Disclosure key={`${range?.from}/${range?.to}`} title={t.custom} open={!range?.period} className="max-w-xl border-0">
          <form action="/analytics" method="get" className="flex flex-wrap items-end gap-3">
            <label className="min-w-0 flex-[1_1_9rem] text-sm">{t.from}
              <Input type="date" name="from" required max={today} defaultValue={range?.from ?? single(params.from)} />
            </label>
            <label className="min-w-0 flex-[1_1_9rem] text-sm">{t.to}
              <Input type="date" name="to" required max={today} defaultValue={range?.to ?? single(params.to)} />
            </label>
            <Button type="submit" variant="outline">{t.apply}</Button>
          </form>
        </Disclosure>
      </section>
      {report ? <ReportBody report={report} locale={locale} /> : <p role="alert" className="rounded-lg border p-4">{t.invalid}</p>}
    </div>
  );
}

function single(value: string | string[] | undefined) {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : "";
}
