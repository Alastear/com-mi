export const REPORT_ZONE = "Asia/Bangkok";
export const REPORT_PERIODS = [7, 30, 90] as const;
type Period = (typeof REPORT_PERIODS)[number];
export type ReportRange = { from: string; to: string; period: Period | null };
export type ReportParams = { days?: string | string[]; from?: string | string[]; to?: string | string[] };

const DAY = 86_400_000;
const calendar = new Intl.DateTimeFormat("sv-SE", { timeZone: REPORT_ZONE, year: "numeric", month: "2-digit", day: "2-digit" });
export const bangkokDay = (instant: Date) => calendar.format(instant);

function isDay(value: unknown): value is string {
  if (typeof value !== "string" || !/^[1-9]\d{3}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

/** Inclusive calendar days, including today; ambiguous or invalid URLs never silently run a different report. */
export function reportRange({ days, from, to }: ReportParams, today: string): ReportRange | null {
  if (from !== undefined || to !== undefined) {
    if (days !== undefined || !isDay(from) || !isDay(to) || from > to || to > today) return null;
    if (Date.parse(to) - Date.parse(from) >= 90 * DAY) return null;
    return { from, to, period: null };
  }
  const period = REPORT_PERIODS.find(n => String(n) === (days ?? "30"));
  if (!period) return null;
  return { from: new Date(Date.parse(today) - (period - 1) * DAY).toISOString().slice(0, 10), to: today, period };
}

/** Download URLs accept date filters only: no caller-supplied owner, shop or duplicate selectors. */
export function exportRange(search: URLSearchParams, today: string) {
  const params: ReportParams = {};
  for (const [key, value] of search) {
    if ((key !== "days" && key !== "from" && key !== "to") || params[key] !== undefined) return null;
    params[key] = value;
  }
  return reportRange(params, today);
}

export const exportFilename = (range: Pick<ReportRange, "from" | "to">) => `com-mi-activity-${range.from}_${range.to}.csv`;
