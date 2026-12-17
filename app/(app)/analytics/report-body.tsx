import { Disclosure } from "@/components/disclosure";
import { REPORT_ZONE } from "@/lib/analytics/range";
import { receiptLabel, reportTotals, type ActivityReport } from "@/lib/analytics/report";
import { intlLocale } from "@/lib/format";
import type { Locale } from "@/lib/i18n/config";
import { fill, getDictionary } from "@/lib/i18n/dictionaries";

const metrics = ["requests", "accepted", "completed"] as const;

export function ReportBody({ report, locale }: { report: ActivityReport; locale: Locale }) {
  const t = getDictionary(locale).analytics;
  if (!report.has_orders) return <p className="rounded-lg border border-dashed p-8 text-center text-muted-foreground">{t.emptyShop}</p>;
  const totals = reportTotals(report.days);
  const dates = new Intl.DateTimeFormat(intlLocale(locale), { day: "numeric", month: "short", timeZone: REPORT_ZONE });
  const date = (value: string) => dates.format(new Date(value));
  const currencies = [...totals.receipts.keys()].sort();
  const max = Math.max(1, ...report.days.map(row => row.requests));
  const first = report.days[0], last = report.days[report.days.length - 1];
  return (
    <>
      <dl className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {metrics.map(key => <div className="glass-panel min-w-0 rounded-xl border p-3 sm:p-5" key={key}>
          <dt className="text-sm text-muted-foreground">{t[key]}</dt>
          <dd className="mt-1 text-3xl font-semibold tabular-nums">{totals[key]}</dd>
        </div>)}
        <div className="glass-panel min-w-0 rounded-xl border p-3 sm:p-5">
          <dt className="text-sm text-muted-foreground">{t.receipts}</dt>
          <dd className="mt-1 font-semibold tabular-nums [overflow-wrap:anywhere]">
            {currencies.length ? currencies.map(code => <span key={code} className="block text-lg">{receiptLabel(totals.receipts.get(code)!, code, locale)}</span>) : <span className="text-sm font-normal">{t.noReceipts}</span>}
          </dd>
        </div>
      </dl>
      <dl className="flex flex-wrap gap-x-8 gap-y-3 text-sm">
        {([[t.open, report.open_now], [t.returning, report.returning_clients]] as const).map(([label, count]) =>
          <div key={label} className="flex items-baseline gap-2"><dt className="text-muted-foreground">{label}</dt><dd className="text-lg font-semibold tabular-nums">{count}</dd></div>)}
      </dl>
      {report.undated_orders > 0 && <p className="border-s-2 border-primary ps-3 text-sm text-muted-foreground">
        {t.partial} {report.first_evidence && fill(t.firstEvidence, { date: new Intl.DateTimeFormat(intlLocale(locale), { dateStyle: "medium", timeZone: REPORT_ZONE }).format(new Date(report.first_evidence)) })}
      </p>}
      {totals.hasActivity ? <section aria-labelledby="trend-heading" className="glass-panel rounded-xl border p-4 sm:p-5">
        <h2 id="trend-heading" className="font-semibold">{t.trend}</h2>
        <div aria-hidden className="mt-4 flex gap-2">
          <div className="flex flex-col justify-between text-xs text-muted-foreground tabular-nums"><span>{max}</span><span>0</span></div>
          <div className="flex h-28 flex-1 items-end gap-px border-y bg-linear-to-t from-accent/35 to-transparent">
            {report.days.map(row => <div key={row.day} className="flex h-full min-w-0 flex-1 items-end justify-center">
              <span className="w-full max-w-12 rounded-t-sm bg-primary" style={{ height: `${100 * row.requests / max}%` }} />
            </div>)}
          </div>
        </div>
        <div aria-hidden className="my-2 flex justify-between text-xs text-muted-foreground"><span>{date(first.day)}</span>{first.day !== last.day && <span>{date(last.day)}</span>}</div>
        <Disclosure title={t.daily}>
          <div className="max-h-80 overflow-auto" tabIndex={0} role="region" aria-label={t.daily}>
            <table className="w-full border-collapse text-end text-sm tabular-nums [&_:is(td,th)]:px-1 [&_:is(td,th)]:py-2 sm:[&_:is(td,th)]:px-2">
              <caption className="sr-only">{t.title} · {t.zone}</caption>
              <thead className="sticky top-0 bg-card"><tr className="border-b">
                <th scope="col" className="text-start">{t.date}</th>
                {metrics.map(key => <th key={key} scope="col" aria-label={t[key]} className="font-medium">{t.columns[key]}</th>)}
                <th scope="col" aria-label={t.receipts} className="font-medium">{t.columns.receipts}</th>
              </tr></thead>
              <tbody>{report.days.map(row => <tr key={row.day} className="border-b last:border-0">
                <th scope="row" className="text-start font-normal whitespace-nowrap"><time dateTime={row.day}>{date(row.day)}</time></th>
                {metrics.map(key => <td key={key}>{row[key]}</td>)}
                <td className="whitespace-nowrap">{Object.keys(row.receipts).length
                  ? Object.keys(row.receipts).sort().map(code => <span key={code} className="block">{receiptLabel(row.receipts[code], code, locale)}</span>)
                  : <><span aria-hidden>—</span><span className="sr-only">{t.noReceipts}</span></>}</td>
              </tr>)}</tbody>
            </table>
          </div>
        </Disclosure>
      </section> : <p className="rounded-lg border border-dashed p-6 text-center text-muted-foreground">{t.emptyRange}</p>}
      <Disclosure title={t.definitions}><p className="max-w-prose text-sm text-muted-foreground">{t.definitionsText}</p></Disclosure>
    </>
  );
}
