import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { sql } from "drizzle-orm";
import { admittedShopSql, currentTotalSql } from "./intake-sql";
import { isNotNullViolation } from "../db/pg-error";

/**
 * ออเดอร์ต้องเกิดได้ทางเดียว
 *
 * เทสต์นี้ตรวจโครงสร้างของโค้ด ไม่ใช่พฤติกรรมตอนรัน — เพราะกฎข้อนี้พังแบบเงียบ ๆ
 * ได้ง่ายมาก: คนเขียนฟีเจอร์ใหม่ที่ต้องสร้างออเดอร์จะ `insert` เองตรง ๆ เพราะมันสั้นกว่า
 * แล้วด่านทั้งหมด (ร้านถูกระงับ ร้านปิด โควตา แช่ TOS) จะหายไปพร้อมกันทีเดียว
 *
 * เหตุผลเต็มอยู่ใน `lib/orders/new-order.ts` และ `docs/06-quotes-and-invites.md` §4.5
 */

function sourceFiles(dir: string, acc: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name === ".next" || name.startsWith(".")) continue;
    const full = join(dir, name);
    if (statSync(full).isDirectory()) sourceFiles(full, acc);
    else if (/\.(ts|tsx)$/.test(name) && !name.endsWith(".test.ts")) acc.push(full);
  }
  return acc;
}

describe("ทางสร้างออเดอร์", () => {
  it("rechecks both accounts, the acting session, price currency and invitation consent at insert", async t => {
    const pg = new PGlite();
    t.after(() => pg.close());
    const db = drizzle(pg);
    const dir = join(process.cwd(), "lib/db/migrations");
    for (const file of readdirSync(dir).filter(f => f.endsWith(".sql")).sort()) {
      await pg.exec(readFileSync(join(dir, file), "utf8"));
    }
    await pg.exec(`insert into "user"(id,name,email) values ('seller','A','a@example.invalid'),('buyer','B','b@example.invalid');
      insert into session(id,user_id,token,expires_at) select 's-'||id,id,id,now()+interval '1 hour' from "user";
      insert into creator_page(id,user_id,display_name,is_published,currency) values ('p','seller','Studio',true,'USD');
      insert into service(id,creator_page_id,slug,title) values ('s','p','art','Art');
      insert into order_invite(id,token,creator_page_id,service_id,created_by_user_id,email)
        values ('i','token','p','s','seller','b@example.invalid');
      insert into order_invite_revision(id,invite_id,created_by_user_id,lines,subtotal_cents,total_cents,delivery_days,revisions_included)
        values ('rev','i','seller','[]',5000,5000,7,1)`);
    const common = { pageId: "p", serviceId: "s", ownerId: "seller", buyerId: "buyer", sessionId: "s-buyer" };
    const store = { ...common, currency: "USD" };
    const claim = { ...common, invite: { id: "i", revisionId: "rev" } };
    const confirm = { ...common, sessionId: "s-seller", invite: { ...claim.invite, claimId: "c" } };
    const admitted = async (v: Parameters<typeof admittedShopSql>[0]) =>
      (await db.execute(sql`select ${admittedShopSql(v)} as shop`)).rows[0].shop;
    assert.equal(await admitted(store), "p");
    await pg.exec(`insert into service_tier(id,service_id,label,price_delta_cents) values('t','s','Ink',2000);
      insert into service_option(id,service_id,label,price_multiplier_bp) values('o','s','License',20000)`);
    const total = async () => (await db.execute(sql`select ${currentTotalSql({
      id: "s", title: "Art", basePriceCents: 0, deliveryDays: 7, depositPercent: 0, revisionsIncluded: 2,
      tiers: [{ id: "t", label: "Ink", priceDeltaCents: 2000 }],
      options: [{ id: "o", label: "License", priceDeltaCents: 0, priceMultiplierBp: 20000, inputType: "checkbox", maxQuantity: null }],
    }, [], 4000)} as total`)).rows[0].total;
    assert.equal(await total(), 4000);
    await pg.exec("update service_option set price_multiplier_bp=30000");
    assert.equal(await total(), null);
    await pg.exec(`update service_option set price_multiplier_bp=20000; update creator_page set tos='["New terms"]'`);
    assert.equal(await total(), null);
    assert.equal(await admitted({ ...store, currency: "THB" }), null);
    assert.equal(await admitted({ ...store, sessionId: "s-seller" }), null);
    assert.equal(await admitted(claim), "p");
    assert.equal(await admitted(confirm), null);
    await pg.exec(`insert into order_invite_claim(id,invite_id,revision_id,user_id) values ('c','i','rev','buyer')`);
    assert.equal(await admitted(confirm), "p");
    for (const [table, id] of [['"user"', "seller"], ['"user"', "buyer"], ["creator_page", "p"]]) {
      await pg.exec(`update ${table} set suspended_at=now() where id='${id}'`);
      for (const v of [store, claim, confirm]) assert.equal(await admitted(v), null);
      await pg.exec(`update ${table} set suspended_at=null where id='${id}'`);
    }
    await pg.exec("update order_invite_claim set withdrawn_at=now()");
    await assert.rejects(db.execute(sql`insert into "order"(id,code,creator_page_id,client_user_id)
      values ('o','ABCDEFGH',${admittedShopSql(confirm)},'buyer')`).execute(),
    err => isNotNullViolation(err, "order", "creator_page_id"));
    await pg.exec("delete from session where id='s-buyer'");
    assert.equal(await admitted(store), null);
    assert.equal(await admitted(claim), null);
  });

  it("มีที่เดียวในทั้งโปรเจกต์ที่ insert แถว order ได้", () => {
    const root = process.cwd();
    const files = [...sourceFiles(join(root, "lib")), ...sourceFiles(join(root, "app"))];
    const writers = files.filter((f) => readFileSync(f, "utf8").includes("insert(schema.order)"));

    assert.deepEqual(
      writers.map((f) => f.slice(root.length + 1).replace(/\\/g, "/")),
      ["lib/orders/new-order.ts"],
      "เจอทางสร้างออเดอร์ทางอื่น — ด่านใน assertCanAcceptNewOrder จะถูกข้ามไปทั้งชุด",
    );
  });
});

describe("มัดจำบนออเดอร์ใหม่", () => {
  it("ตัวเขียนต้องส่ง depositCents ลงแถว ไม่ใช่ปล่อยให้ default เป็น 0", () => {
    /**
     * ตรวจที่ตัวโค้ด เพราะพลาดข้อนี้แล้วไม่มีอะไรพัง — ออเดอร์เกิดปกติ
     * แค่ด่านมัดจำเงียบไปเฉย ๆ (`depositSatisfied()` เป็นจริงเสมอเมื่อค่าเป็น 0)
     * ซึ่งเป็นรูเดิมที่เคยอยู่ในระบบมาตลอดโดยไม่มีใครเห็น
     */
    const src = readFileSync(join(process.cwd(), "lib/orders/new-order.ts"), "utf8");
    assert.match(src, /depositCents: quote\.depositCents \?\? 0/);
  });
});
