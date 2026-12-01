import Link from "next/link";
import { Disclosure } from "@/components/disclosure";
import { LockedFeature } from "@/components/locked-feature";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ownActivityReport } from "@/lib/analytics/queries";
import { exportFilename, REPORT_PERIODS, REPORT_ZONE } from "@/lib/analytics/range";
import { fill, getDictionary } from "@/lib/i18n/dictionaries";
import { getLocale } from "@/lib/i18n/server";
import { intlLocale } from "@/lib/format";
import { ReportBody } from "./report-body";
import { CsvDownload } from "./csv-download";

export default async function AnalyticsPage({ searchParams }: PageProps<"/analytics">) {
  const [locale, params] = await Promise.all([getLocale(), searchParams]);
  const t = getDictionary(locale).analytics;
  const result = await ownActivityReport(params);
  if (!result) return <LockedFeature feature="analytics" />;
  const { today, range, report, canReport, canExport } = result;
  const date = new Intl.DateTimeFormat(intlLocale(locale), { dateStyle: "medium", timeZone: REPORT_ZONE });
  return (
    <div className="mx-auto w-full max-w-5xl space-y-6 px-4 py-6 sm:px-6 lg:py-8">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">{canReport ? t.title : t.csv.title}</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            {range && `${date.formatRange(new Date(range.from), new Date(range.to))} · `}{t.zone}
          </p>
        </div>
        {canExport && range && <CsvDownload key={exportFilename(range)} filename={exportFilename(range)}
          href={`/api/analytics/export?from=${range.from}&to=${range.to}`} />}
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
            <Button type="submit" variant="outline">{canReport ? t.apply : t.csv.apply}</Button>
          </form>
        </Disclosure>
      </section>
      {!range && <p role="alert" className="rounded-lg border p-4">{t.invalid}</p>}
      {report && <ReportBody report={report} locale={locale} />}
      {canExport && range && <p className="max-w-prose text-sm text-muted-foreground">{t.csv.description}</p>}
    </div>
  );
}

function single(value: string | string[] | undefined) {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : "";
}
