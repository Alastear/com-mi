import { intlLocale } from "@/lib/format";
import type { Locale } from "@/lib/i18n/config";

export type ReportDay = {
  day: string;
  requests: number;
  accepted: number;
  completed: number;
  receipts: Record<string, string>; // currency → integer minor units; SQL sums may exceed int32
};

export type ActivityReport = {
  days: ReportDay[];
  has_orders: boolean;
  open_now: number;
  returning_clients: number;
  undated_orders: number;
  first_evidence: string | null;
};

/** The cards and the daily table use the same rows; no independent totals or currency conversion. */
export function reportTotals(days: ReportDay[]) {
  const receipts = new Map<string, bigint>();
  let requests = 0, accepted = 0, completed = 0;
  for (const day of days) {
    requests += day.requests;
    accepted += day.accepted;
    completed += day.completed;
    for (const [currency, cents] of Object.entries(day.receipts)) {
      receipts.set(currency, (receipts.get(currency) ?? BigInt(0)) + BigInt(cents));
    }
  }
  return { requests, accepted, completed, receipts, hasActivity: Boolean(requests || accepted || completed || receipts.size) };
}

/** No floating-point rounding or locale separators in the underlying decimal amount. */
export function receiptDecimal(cents: string | bigint | number) {
  const digits = String(cents).replace(/^-/, "").padStart(3, "0");
  return `${String(cents).startsWith("-") ? "-" : ""}${digits.slice(0, -2)}.${digits.slice(-2)}` as `${number}`;
}

export function receiptLabel(cents: string | bigint, currency: string, locale: Locale) {
  const amount = receiptDecimal(cents);
  const number = new Intl.NumberFormat(intlLocale(locale), { minimumFractionDigits: amount.endsWith(".00") ? 0 : 2, maximumFractionDigits: 2 });
  return `${number.format(amount)} ${currency}`;
}
