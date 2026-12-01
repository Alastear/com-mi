import type { Locale } from "@/lib/i18n/config";
import { getDictionary } from "@/lib/i18n/dictionaries";
import { receiptDecimal } from "./report";

export type ExportEntry = {
  day: string; code: string; kind: "requested" | "accepted" | "completed" | "receipt";
  payment_ref: string | null; currency: string | null; amount_cents: number | null;
};

/** Quoting protects CSV boundaries, not spreadsheet formulas. Neutralize untrusted text first. */
function textCell(value: string) {
  if (/^[\s\p{Cc}\p{Cf}]*[=+\-@＝＋－＠]|^[\t\r\n]/u.test(value)) value = `'${value}`;
  return /[",\r\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value;
}

export function activityCsv(entries: ExportEntry[], locale: Locale) {
  const { headers, events } = getDictionary(locale).analytics.csv;
  const lines = [[headers.day, headers.code, headers.kind, headers.payment, headers.currency, headers.amount].map(textCell).join(",")];
  for (const entry of entries) {
    const fields = [entry.day, entry.code, events[entry.kind], entry.payment_ref ?? "", entry.currency ?? ""].map(textCell);
    // The only numeric cell comes from an integer DB column. Blank is distinct from a confirmed zero.
    fields.push(entry.amount_cents === null ? "" : receiptDecimal(entry.amount_cents));
    lines.push(fields.join(","));
  }
  return "\uFEFF" + lines.join("\r\n") + "\r\n";
}
