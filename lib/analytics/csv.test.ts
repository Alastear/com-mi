import assert from "node:assert/strict";
import { test } from "node:test";
import { activityCsv, type ExportEntry } from "./csv";
import { exportRange } from "./range";

const receipt: ExportEntry = { day: "2026-11-01", code: "CM1", kind: "receipt", payment_ref: "p1", currency: "THB", amount_cents: 25 };
const header = "Date (Bangkok),Order code,Activity,Payment reference,Currency,Confirmed amount";

test("CSV has a UTF-8 BOM, CRLF records, exact decimals and only the six public export fields", () => {
  const csv = activityCsv([
    { ...receipt, code: 'งาน, "หนึ่ง"\r\nสอง', amount_cents: 0, privateNote: "private" } as ExportEntry,
    receipt, { ...receipt, kind: "requested", payment_ref: null, currency: null, amount_cents: null },
  ], "en");
  assert.equal(csv, `\uFEFF${header}\r\n2026-11-01,"งาน, ""หนึ่ง""\r\nสอง",Payment received,p1,THB,0.00\r\n`
    + "2026-11-01,CM1,Payment received,p1,THB,0.25\r\n2026-11-01,CM1,Requested,,,\r\n");
  assert.deepEqual([...Buffer.from(csv).subarray(0, 3)], [0xef, 0xbb, 0xbf]);
  assert.equal(activityCsv([], "en"), `\uFEFF${header}\r\n`);
  assert.match(activityCsv([receipt], "th"), /รหัสงาน.*\r\n2026-11-01,CM1,รับเงิน,p1,THB,0\.25\r\n/u);
});

test("spreadsheet formula prefixes are made literal even behind whitespace, controls and formatting marks", () => {
  for (const text of ["=1", " \t+2", "\u0001-3", "\u200B@demo", "\uFEFF  ＝1", "\tlabel"]) {
    const csv = activityCsv([{ ...receipt, code: text, currency: text, payment_ref: text }], "en");
    assert.ok(csv.endsWith(`2026-11-01,'${text},Payment received,'${text},'${text},0.25\r\n`));
  }
  assert.ok(activityCsv([{ ...receipt, code: '\r\n =1,"two"' }], "en").includes(`,"'\r\n =1,""two""",`));
});

test("download filters match report periods and reject duplicate dates or shop selectors", () => {
  const range = (query: string) => exportRange(new URLSearchParams(query), "2026-11-03");
  assert.deepEqual(range("days=7"), { from: "2026-10-28", to: "2026-11-03", period: 7 });
  assert.deepEqual(range("from=2026-11-01&to=2026-11-02"), { from: "2026-11-01", to: "2026-11-02", period: null });
  for (const query of ["days=7&days=7", "from=2026-11-01&from=2026-11-02&to=2026-11-02", "shop=other", "creatorPageId=other&days=7",
    "days=30&from=2026-11-01&to=2026-11-02", "from=2026-01-01&to=2026-11-03", "from=2026-11-03&to=2026-11-04"]) {
    assert.equal(range(query), null);
  }
});
