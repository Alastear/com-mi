import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { reportTotals, type ActivityReport } from "./report";
import { activityExportSql, activityReportSql, CSV_ROW_LIMIT } from "./sql";
import type { ExportEntry } from "./csv";

test("shop activity reconciles dated transitions and current receipts in PostgreSQL", async t => {
  const pg = new PGlite();
  t.after(() => pg.close());
  const migrations = new URL("../db/migrations/", import.meta.url);
  for (const file of (await readdir(migrations)).filter(f => f.endsWith(".sql")).sort()) {
    await pg.exec(await readFile(new URL(file, migrations), "utf8"));
  }
  await pg.exec(`
    set timezone to 'America/New_York';
    insert into "user"(id,name,email) select id,id,id||'@example.invalid' from unnest(array['a','b','c','d','e']) as u(id);
    insert into creator_page(id,user_id,display_name) values ('pa','a','A'),('pb','b','B');
    insert into "order"(id,code,creator_page_id,client_user_id,status,currency,created_at,completed_at) values
      ('old','o1','pa','d','completed','THB','2026-10-01T00:00Z','2026-11-01T01:00Z'),
      ('quote','o2','pa','d','completed','THB','2026-10-31T17:00Z',null),
      ('invite','o3','pa','e','accepted','USD','2026-11-01T16:59:59Z',null),
      ('unknown','o4','pa','c','completed','THB','2026-10-20T00:00Z',null),
      ('declined','o5','pa','c','cancelled','THB','2026-11-01T17:00Z',null),
      ('end','o6','pa','c','requested','THB','2026-11-02T17:00Z',null),
      ('other','o7','pb','e','completed','EUR','2026-11-01T00:00Z','2026-11-01T00:30Z'),
      ('prior','o8','pb','e','completed','THB','2026-10-01T00:00Z','2026-10-10T00:00Z');
    insert into message(id,order_id,is_system_event,event_type,event_data,created_at) values
      ('m1','old',true,'status_changed','{"to":"accepted"}','2026-10-02T00:00Z'),
      ('m2','quote',true,'quote_accepted','{}','2026-11-01T00:00Z'),
      ('m3','quote',true,'status_changed','{"to":"completed"}','2026-11-01T17:01Z'),
      ('m4','quote',true,'status_changed','{"to":"accepted"}','2026-11-01T00:01Z'),
      ('m5','unknown',false,'status_changed','{"to":"accepted"}','2026-11-01T00:00Z'),
      ('m6','declined',true,'status_changed','{"from":"requested","to":"cancelled"}','2026-11-01T18:00Z'),
      ('m7','other',true,'quote_accepted','{}','2026-11-01T00:02Z'),
      ('m8','prior',true,'quote_accepted','{}','2026-10-01T01:00Z'),
      ('m9','end',true,'invite_confirmed','{}','2026-11-02T17:00Z');
    insert into order_quote(id,order_id,created_by_user_id,lines,subtotal_cents,total_cents,accepted_at)
      values ('q1','quote','a','[]',10000,10000,'2026-11-01T00:00Z');
    insert into order_invite(id,token,creator_page_id,created_by_user_id,email,confirmed_at,order_id)
      values ('i1','token','pa','a','e@example.invalid','2026-11-01T16:59:59Z','invite');
    insert into payment_record(id,order_id,amount_cents,paid_at,verified_at,rejected_at,voided_at) values
      ('p1','old',1000,'2026-10-31T17:00Z','2026-11-03T00:00Z',null,null),
      ('p2','old',250,'2026-11-01T00:00Z','2026-11-01T00:01Z',null,null),
      ('p3','invite',765,'2026-11-01T17:00Z','2026-11-01T18:00Z',null,null),
      ('p4','old',999,'2026-11-01T00:00Z',null,null,null),
      ('p5','old',999,'2026-11-01T00:00Z',null,'2026-11-01T10:00Z',null),
      ('p6','old',999,'2026-11-01T00:00Z','2026-11-01T00:01Z',null,'2026-12-01T00:00Z'),
      ('p7','old',999,'2026-11-02T17:00Z','2026-11-03T00:00Z',null,null),
      ('p8','other',999,'2026-11-01T00:00Z','2026-11-01T00:01Z',null,null),
      ('p9','invite',35,'2026-11-01T12:00Z','2026-11-01T13:00Z',null,null);
  `);
  const db = drizzle(pg);
  async function report(shopId: string, from = "2026-11-01", to = "2026-11-02") {
    const { rows: [row] } = await db.execute<ActivityReport>(activityReportSql(shopId, { from, to, period: null }));
    return row;
  }
  async function entries(shopId: string, from = "2026-11-01", to = "2026-11-02") {
    return (await db.execute<ExportEntry>(activityExportSql(shopId, { from, to, period: null }))).rows;
  }
  const row = await report("pa");
  assert.deepEqual(row.days, [
    { day: "2026-11-01", requests: 2, accepted: 2, completed: 1, receipts: { THB: "1250", USD: "35" } },
    { day: "2026-11-02", requests: 1, accepted: 0, completed: 1, receipts: { USD: "765" } },
  ]);
  assert.equal(row.open_now, 1);
  assert.equal(row.returning_clients, 1);
  assert.equal(row.undated_orders, 1);
  assert.equal(row.first_evidence, "2026-10-02");
  assert.deepEqual(reportTotals(row.days).receipts, new Map([["THB", BigInt(1250)], ["USD", BigInt(800)]]));
  await t.test("individual export events reconcile to every report day and currency, including split receipts and prior orders", async () => {
    const rows = await entries("pa");
    assert.deepEqual(rows.filter(r => r.kind === "receipt").map(r => [r.code, r.payment_ref]), [["o1", "p1"], ["o1", "p2"], ["o3", "p9"], ["o3", "p3"]]);
    assert.equal(rows.length, 11);
    for (const { day, receipts, ...counts } of row.days) {
      const sameDay = rows.filter(r => r.day === day);
      for (const [kind, n] of [["requested", counts.requests], ["accepted", counts.accepted], ["completed", counts.completed]] as const) {
        assert.equal(sameDay.filter(r => r.kind === kind && r.amount_cents === null).length, n);
      }
      const amounts = new Map<string, bigint>();
      for (const r of sameDay.filter(r => r.kind === "receipt")) amounts.set(r.currency!, (amounts.get(r.currency!) ?? BigInt(0)) + BigInt(r.amount_cents!));
      assert.deepEqual(Object.fromEntries(Array.from(amounts, ([c, n]) => [c, String(n)])), receipts);
    }
    assert.deepEqual(await entries("empty"), []);
    assert.deepEqual(await entries("pa", "2026-09-01", "2026-09-07"), []);
    assert.deepEqual([...new Set((await entries("pb")).map(r => r.code))], ["o7"]);
  });
  await pg.exec("update payment_record set voided_at=now() where id='p2'");
  assert.deepEqual((await report("pa")).days[0].receipts, { THB: "1000", USD: "35" });
  assert.ok(!(await entries("pa")).some(r => r.payment_ref === "p2"));
  const quiet = await report("pa", "2026-09-01", "2026-09-07");
  assert.equal(quiet.has_orders, true);
  assert.equal(reportTotals(quiet.days).hasActivity, false);
  assert.equal((await report("empty")).has_orders, false);
  assert.deepEqual((await report("pb")).days[0].receipts, { EUR: "999" });
  await t.test("export query returns a bounded overflow sentinel even when one day exceeds the limit", async () => {
    await pg.exec(`insert into "order"(id,code,creator_page_id,client_user_id,created_at)
      select 'bulk-'||n,'bulk-'||n,'pa','d','2025-01-01T05:00Z' from generate_series(1, ${CSV_ROW_LIMIT + 2}) n`);
    assert.equal((await entries("pa", "2025-01-01", "2025-01-01")).length, CSV_ROW_LIMIT + 1);
  });
});
