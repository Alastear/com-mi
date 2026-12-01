import assert from "node:assert/strict";
import { test } from "node:test";
import { bangkokDay, reportRange, type ReportParams } from "./range";
import { receiptLabel } from "./report";

test("presets include the current Bangkok calendar day, across midnight and a leap day", () => {
  assert.equal(bangkokDay(new Date("2024-02-29T16:59:59.999Z")), "2024-02-29");
  const today = bangkokDay(new Date("2024-02-29T17:00:00Z"));
  assert.deepEqual(reportRange({ days: "7" }, today), { period: 7, from: "2024-02-24", to: "2024-03-01" });
  assert.deepEqual(reportRange({}, today), { period: 30, from: "2024-02-01", to: "2024-03-01" });
});

test("custom windows admit exactly 1–90 real days and reject ambiguous or invalid URLs", () => {
  const today = "2026-05-01";
  assert.ok(reportRange({ from: "2026-02-01", to: today }, today));
  assert.ok(reportRange({ from: today, to: today }, today));
  const invalid: ReportParams[] = [
    { from: "2026-01-31", to: today }, { from: "2026-02-29", to: today }, { from: "2026-04-31", to: today },
    { from: "2026-04-02", to: "2026-04-01" }, { from: today, to: "2026-05-02" },
    { from: today }, { days: "30", from: today, to: today }, { to: [today], from: today }, { days: "7000" }, { days: ["7", "30"] },
  ];
  for (const params of invalid) assert.equal(reportRange(params, today), null);
});

test("receipt display preserves individual minor units even above Number.MAX_SAFE_INTEGER", () => {
  assert.equal(receiptLabel("9007199254740993", "THB", "en"), "90,071,992,547,409.93 THB");
  assert.equal(receiptLabel("1", "USD", "en"), "0.01 USD");
});
