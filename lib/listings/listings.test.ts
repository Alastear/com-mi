import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { sql, type SQL } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { hasPgCode, isNotNullViolation, isUniqueViolation } from "@/lib/db/pg-error";
import { newId } from "@/lib/db/id";
import { admittedBuyerSql, capacityUsageSql, lockCapacitySql } from "@/lib/orders/capacity";
import { claimDeliverySql, dispatchSql, enqueueOrderSql, type Lease } from "@/lib/notifications/outbox/sql";
import { renderRequestNotice } from "@/lib/email/templates";
import { getDictionary } from "@/lib/i18n/dictionaries";
import { notificationText } from "@/lib/notifications/labels";
import { Offer, Purchase } from "./rules";
import { admittedListingSql, contractSql, coverAccessSql, dueSql, expireSql, previousSql, publicSql, reserveSql, saveSql,
  stopSql, storeSql, studioSql, syncCoversSql, type PublicOffer, type StudioListing } from "./sql";

const viewer = (userId: string) => ({ userId, sessionId: `s-${userId}` });
const owner = viewer("artist"), buyer = viewer("buyer"), other = viewer("other");
const adopt: Offer = { id: newId("lst"), kind: "adopt", slots: 1, revision: 0, status: "published", title: "Moon",
  description: "Original character", rights: "Personal use", price: 850, days: 3, currency: "THB", cover: newId("med") };

test("a buyer accepts a revision, never a client-supplied price, stock, expiry or buyer id", () => {
  const input = { id: adopt.id, revision: 1, request: crypto.randomUUID(), accepted: true, terms: "a".repeat(64), note: "" };
  assert.ok(Purchase.safeParse(input).success);
  for (const override of [{ accepted: false }, { price: 0 }, { slots: 2 }, { expires: "tomorrow" }, { userId: "other" }]) {
    assert.equal(Purchase.safeParse({ ...input, ...override }).success, false);
  }
  assert.ok(Offer.safeParse(adopt).success);
  for (const override of [{ slots: 2 }, { kind: "ych", slots: 21 }, { price: 1.5 }, { price: 0 }, { rights: " " }, { days: 0 }]) {
    assert.equal(Offer.safeParse({ ...adopt, ...override }).success, false);
  }
});

test("fixed listings: seller boundaries, immutable revisions and payment-aware inventory", async t => {
  const pg = new PGlite();
  t.after(() => pg.close());
  const db = drizzle(pg);
  const q = async <T extends Record<string, unknown> = Record<string, unknown>>(s: SQL) => (await db.execute(s)).rows as T[];
  const dir = new URL("../db/migrations/", import.meta.url);
  for (const file of (await readdir(dir)).filter(f => f.endsWith(".sql")).sort()) {
    if (file.startsWith("0037")) assert.equal((await q(storeSql))[0].ready, false);
    await pg.exec(await readFile(new URL(file, dir), "utf8"));
  }
  assert.equal((await q(storeSql))[0].ready, true);
  await pg.exec(`insert into "user"(id,name,email,email_verified,handle)
      select id,id,id||'@example.invalid',true,id from unnest(array['artist','buyer','other','last']) id;
    insert into session(id,user_id,token,expires_at) select 's-'||id,id,id,now()+interval '1 hour' from "user";
    insert into creator_page(id,user_id,display_name,is_published,status,bank_account_number)
      values('shop','artist','A',true,'open','test'),('else','other','B',true,'open','test');
    insert into media(id,owner_user_id,pathname,url,kind,content_type,access) values
      ('${adopt.cover}','artist','test','/moon','listing','image/webp','public'),
      ('other','other','test','/other','listing','image/webp','public'),
      ('private','artist','test','/secret','final','image/webp','private'),
      ('new','artist','test','/sun','listing','image/webp','public');`);
  const save = (v: Offer, beta = false) => q(saveSql(owner, "shop", v, beta));
  const read = async (id = adopt.id) => (await q<PublicOffer>(publicSql({ id })))[0];
  const studio = () => q<StudioListing>(studioSql(owner, "shop"));
  const book = (item: PublicOffer, id: string, by = buyer, request = id) => db.transaction(async tx => {
    const checkout = { ...item, request };
    await tx.execute(lockCapacitySql("shop"));
    const shop = admittedListingSql(by, checkout, item.page, item.owner);
    await tx.execute(sql`insert into "order"(id,code,creator_page_id,client_user_id,status,total_cents,deposit_cents)
      values(${id},${id},${shop},${admittedBuyerSql("shop", by.userId, true, undefined, false)},'accepted',
        ${item.price_cents},${item.price_cents})`);
    await tx.execute(enqueueOrderSql(id, "sandbox"));
    await tx.execute(sql`insert into order_item(id,order_id,kind,source_id,label,unit_price_cents)
      values(${id},${id},'base',${item.id},${item.title},${item.price_cents})`);
    await tx.execute(reserveSql(id, by.userId, checkout));
  });
  const unavailable = (e: unknown) => isNotNullViolation(e, "order", "creator_page_id");
  const full = (e: unknown) => isNotNullViolation(e, "listing_reservation", "slot");
  const age = (id: string) => q(sql`update listing_reservation set reserved_at=now()-interval '25 hours',expires_at=now() where order_id=${id}`);

  await t.test("both pilot gates, matching session, public cover and owner are mandatory", async () => {
    const upload = (by: typeof owner) => q(sql`select 1 where ${coverAccessSql(by)}`);
    assert.deepEqual(await save(adopt), []);
    await pg.exec(`insert into capability_rollout(capability,status) values('listings','beta'),('notification_outbox','beta')`);
    assert.deepEqual(await upload(owner), []);
    assert.deepEqual(await save(adopt), []);
    await pg.exec(`insert into capability_cohort(capability,creator_page_id,cohort) select capability,'shop','beta' from capability_rollout`);
    assert.equal((await upload(owner)).length, 1);
    for (const v of [other, { ...owner, sessionId: buyer.sessionId }]) {
      assert.deepEqual(await upload(v), []);
      assert.deepEqual(await q(saveSql(v, "shop", adopt)), []);
      assert.deepEqual(await q(studioSql(v, "shop")), []);
    }
    for (const cover of ["other", "private", "missing"]) assert.deepEqual(await save({ ...adopt, cover }), []);
    assert.deepEqual(await save({ ...adopt, status: "draft" }), [{ revision: 1 }]);
    assert.equal(await read(), undefined);
    assert.deepEqual(await save(adopt), []);
    assert.deepEqual(await save({ ...adopt, revision: 1 }), [{ revision: 2 }]);
    await q(syncCoversSql("artist"));
    assert.deepEqual(await q(sql`select url from media where status='linked'`), [{ url: "/moon" }]);
    assert.equal((await q(publicSql({ page: "shop" }))).length, 1);
    const item = await read();
    await assert.rejects(book(item, "self", owner), unavailable);
    await assert.rejects(book(item, "stolen", { ...buyer, sessionId: other.sessionId }), unavailable);
    await pg.exec(`update "user" set suspended_at=now() where id='buyer'`);
    await assert.rejects(book(item, "suspended"), unavailable);
    await pg.exec(`update "user" set suspended_at=null where id='buyer'`);
    for (const [off, on] of [
      ["update creator_page set status='closed'", "update creator_page set status='open'"],
      ["update creator_page set is_published=false", "update creator_page set is_published=true"],
      ["update creator_page set is_demo=true", "update creator_page set is_demo=false"],
      ["update creator_page set bank_account_number=null", "update creator_page set bank_account_number='test'"],
      ["update creator_page set currency='USD'", "update creator_page set currency='THB'"],
      ["update creator_page set suspended_at=now()", "update creator_page set suspended_at=null"],
      [`update "user" set suspended_at=now() where id='artist'`, `update "user" set suspended_at=null`],
      ["update capability_rollout set status='paused'", "update capability_rollout set status='beta'"],
      ["update capability_cohort set cohort='revoked'", "update capability_cohort set cohort='beta'"],
    ]) {
      await pg.exec(off);
      assert.equal(await read(), undefined);
      await assert.rejects(book(item, "blocked"), unavailable);
      await pg.exec(on);
    }
    await pg.exec(`update creator_page set tos='["new"]'`);
    await assert.rejects(book(item, "oldterms"), unavailable);
  });

  await t.test("one adopt across all revisions; an old tab cannot accept changed terms", async () => {
    const item = await read();
    await book(item, "one");
    assert.equal((await read()).available, 0);
    assert.deepEqual(await q(previousSql(other, item.id, "one")), []);
    assert.deepEqual(await q(previousSql(buyer, item.id)), [{ code: "one" }]);
    assert.deepEqual(await save({ ...adopt, revision: 2, rights: "Commercial", price: 1500, cover: "new" }), [{ revision: 3 }]);
    assert.deepEqual(await save({ ...adopt, revision: 2 }), []);
    await assert.rejects(book(item, "stale", other), unavailable);
    await assert.rejects(book(await read(), "second", other), full);
    assert.deepEqual(await q(sql`select order_id from domain_event`), [{ order_id: "one" }]);
    assert.deepEqual(await q(capacityUsageSql("shop", "artist", true)), [{ orders: 1, reserved: 0 }]);
    await q(syncCoversSql("artist"));
    assert.equal((await q(contractSql("one", "buyer")))[0].rights, "Personal use");
    assert.equal((await q(contractSql("one", "artist")))[0].url, "/moon");
    assert.deepEqual(await q(contractSql("one", "other")), []);
    await assert.rejects(pg.exec(`update listing_version set rights='changed'`), /append-only/);
    await assert.rejects(pg.exec(`delete from listing_version`), /append-only/);
    await assert.rejects(pg.exec(`delete from listing`), /listing_contract/);
    await assert.rejects(pg.exec(`update "order" set total_cents=100`), /cannot be changed/);
    assert.equal((await read()).price_cents, 150000);
  });

  await t.test("a new accepted listing gets a reservation notice; late notices are suppressed", async () => {
    const [bell] = await q<{ data: Record<string, string> }>(sql`select data from notification where entity_id='one'`);
    assert.match(notificationText(getDictionary("en"), "order_created", bell.data)!, /reservation #one/);
    const [job] = await q<Lease>(claimDeliverySql("sandbox"));
    const send = async () => (await q(dispatchSql("sandbox", job)))[0];
    assert.equal((await send()).listing, true);
    assert.equal((await send()).code, "one");
    assert.match(renderRequestNotice("one", "en", true).body, /accepted automatically/);
    await q(sql`update notification_delivery set created_at=now()-interval '25 hours' where id=${job.id}`);
    assert.equal((await send()).email, null);
  });

  await t.test("pending report freezes expiry and cancellation; rejection allows exactly one release", async () => {
    await pg.exec("insert into payment_record(id,order_id,amount_cents) values('pay','one',85000)");
    await age("one");
    assert.deepEqual(await q(dueSql(20)), []);
    assert.deepEqual(await q(expireSql("one")), []);
    assert.deepEqual(await q(sql`update "order" set status='cancelled' where id='one' returning id`), []);
    await assert.rejects(book(await read(), "second", other), full);
    await pg.exec("update payment_record set rejected_at=now()");
    await assert.rejects(pg.exec("insert into payment_record(id,order_id) values('late','one')"), e => hasPgCode(e, "PLS01"));
    assert.equal((await read()).available, 1);
    assert.deepEqual(await q(dueSql(20, ["another"])), []);
    assert.deepEqual(await q(dueSql(20, ["one"])), [{ id: "one", code: "one" }]);
    assert.equal((await q(expireSql("one"))).length, 2);
    assert.deepEqual(await q(expireSql("one")), []);
    assert.deepEqual(await q(previousSql(buyer, adopt.id)), []);
    assert.deepEqual(await q(previousSql(buyer, adopt.id, "one")), [{ code: "one" }]);
    await assert.rejects(book(await read(), "replay", buyer, "one"), e => isUniqueViolation(e, "listing_retry"));
    await book(await read(), "replacement", other);
  });

  await t.test("verified sales stay sold after cancellation and a later payment reversal", async () => {
    await pg.exec(`insert into payment_record(id,order_id,amount_cents) values('paid','replacement',150000)`);
    await age("replacement");
    await pg.exec(`update payment_record set verified_at=now() where id='paid';
      update "order" set amount_paid_cents=150000 where id='replacement';
      update payment_record set voided_at=now() where id='paid';
      update "order" set amount_paid_cents=0,status='cancelled' where id='replacement'`);
    assert.equal(await read(), undefined);
    assert.equal((await studio())[0].status, "sold");
    assert.deepEqual(await save({ ...adopt, revision: 3 }), []);
    assert.deepEqual(await q(dueSql(20)), []);
  });

  await t.test("YCH stock survives edits, pauses and archive; partial receipts protect a hold", async () => {
    const ych = { ...adopt, id: newId("lst"), kind: "ych" as const, slots: 2 };
    await save(ych);
    const offer = await read(ych.id);
    await book(offer, "first");
    await assert.rejects(book(offer, "again"), e => isUniqueViolation(e, "listing_live_client"));
    await book(offer, "second", other);
    await assert.rejects(book(offer, "last", viewer("last")), full);
    assert.deepEqual(await save({ ...ych, revision: 1, slots: 3 }), []);
    await pg.exec(`update "order" set status='cancelled' where id='first';
      insert into payment_record(id,order_id,amount_cents,verified_at) values('part','second',100,now());
      update "order" set amount_paid_cents=100 where id='second'`);
    await age("second");
    assert.deepEqual(await q(dueSql(20)), []);
    assert.equal((await read(ych.id)).available, 1);
    const pause = { id: ych.id, revision: 1, status: "paused" as const };
    assert.deepEqual(await q(stopSql(other, "shop", pause)), []);
    await q(stopSql(owner, "shop", pause));
    assert.equal(await read(ych.id), undefined);
    await save({ ...ych, revision: 2 });
    await assert.rejects(book(offer, "old", viewer("last")), unavailable);
    await q(stopSql(owner, "shop", { ...pause, revision: 3, status: "archived" }));
    assert.equal(await read(ych.id), undefined);
    assert.equal((await q(contractSql("second", "other")))[0].title, "Moon");
    assert.deepEqual(await save({ ...ych, revision: 4 }), []);
  });

  await t.test("Free 3 published, beta/Pro unlimited, expired plan and freed quota", async () => {
    const ids = Array.from({ length: 6 }, () => newId("lst"));
    for (const id of ids.slice(0, 3)) assert.equal((await save({ ...adopt, id })).length, 1);
    assert.deepEqual(await save({ ...adopt, id: ids[3] }), []);
    await q(stopSql(owner, "shop", { id: ids[0], revision: 1, status: "paused" }));
    assert.equal((await save({ ...adopt, id: ids[3] })).length, 1);
    assert.equal((await save({ ...adopt, id: ids[4] }, true)).length, 1);
    await pg.exec(`update "user" set plan='pro',plan_until=now() where id='artist'`);
    assert.deepEqual(await save({ ...adopt, id: ids[5] }), []);
    await pg.exec(`update "user" set plan_until=now()+interval '1 day' where id='artist'`);
    assert.equal((await save({ ...adopt, id: ids[5] })).length, 1);
    assert.equal((await q(publicSql({ page: "shop" }))).length, 5);
  });

  await t.test("retire unused artwork but retain contract covers even after archival", async () => {
    await pg.exec(`insert into media(id,owner_user_id,pathname,url,kind,content_type,access) values
      ('temp','artist','test','/draft','listing','image/webp','public')`);
    const id = newId("lst");
    await save({ ...adopt, id, status: "draft", cover: "temp" });
    await q(syncCoversSql("artist"));
    const status = async () => (await q(sql`select status from media where id='temp'`))[0].status;
    assert.equal(await status(), "linked");
    await q(stopSql(owner, "shop", { id, revision: 1, status: "archived" }));
    await q(stopSql(owner, "shop", { id: adopt.id, revision: 3, status: "archived" }));
    await q(syncCoversSql("artist"));
    assert.equal(await status(), "orphan");
    assert.equal((await q(sql`select status from media where id='new'`))[0].status, "linked");
    await q(sql`delete from listing where id=${id}`);
    assert.deepEqual(await q(sql`select * from listing_version where listing_id=${id}`), []);
  });
});
