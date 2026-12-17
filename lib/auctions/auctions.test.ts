import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { sql, type SQL } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { newId } from "@/lib/db/id";
import { dueSql, expireSql, publicSql, saveSql, stopSql } from "@/lib/listings/sql";
import { capacityUsageSql, lockCapacitySql } from "@/lib/orders/capacity";
import { enqueueOrderSql } from "@/lib/notifications/outbox/sql";
import { lockRoundSql, readySql } from "./access";
import { endingSql } from "./notices";
import { detailSql, participationSql, reportSql, sellerSql, storefrontSql, workSql, type Detail, type Participation } from "./read";
import { BidInput, Manage } from "./rules";
import { admittedAwardSql, awardConsentSql, awardSql, closeWithoutAwardSql, existingAwardSql, reserveAwardSql, type Award } from "./settlement";
import { archiveSql, bidSql, cancelSql, priorBidSql, startSql } from "./sql";

const viewer = (userId: string) => ({ userId, sessionId: `s-${userId}` });
const artist = viewer("artist"), ada = viewer("ada"), ben = viewer("ben");
const listing = newId("lst"), id = newId("auc"), mode = "sandbox";
const open = { action: "open", listing, revision: 1, start: 100, step: 10, hours: 1 } as const;
const input = (version: number, amount: number): BidInput => ({ id, version, amount, agreed: true, request: crypto.randomUUID() });

test("the signed-in buyer commits to a bounded integer amount on one specific round", () => {
  assert.ok(Manage.safeParse(open).success);
  for (const patch of [{ step: 0 }, { hours: 169 }, { end: 1 }, { start: 0.1 }, { buyer: "ben" }])
    assert.equal(Manage.safeParse({ ...open, ...patch }).success, false);
  assert.ok(BidInput.safeParse(input(0, 1_000_000)).success);
  for (const amount of [0, -1, 1.2, 1_000_001, Number.MAX_SAFE_INTEGER, NaN, Infinity])
    assert.equal(BidInput.safeParse(input(1, amount)).success, false);
  for (const patch of [{ agreed: false }, { version: -1 }, { buyer: "ada" }, { ends: "now" }, { request: "" }])
    assert.equal(BidInput.safeParse({ ...input(0, 1), ...patch }).success, false);
});

test("auction ledger and inventory share the shop lock and DB clock", async t => {
  const pg = new PGlite();
  t.after(() => pg.close());
  const db = drizzle(pg);
  const q = async <T extends Record<string, unknown> = Record<string, unknown>>(s: SQL) => (await db.execute(s)).rows as T[];
  const dir = new URL("../db/migrations/", import.meta.url);
  for (const f of (await readdir(dir)).filter(n => n.endsWith(".sql")).sort()) {
    if (f.startsWith("0038")) assert.equal((await q(readySql))[0].ready, false);
    await pg.exec(await readFile(new URL(f, dir), "utf8"));
  }
  assert.equal((await q(readySql))[0].ready, true);
  await pg.exec(`insert into "user"(id,name,email,handle) select id,id,id||'@example.invalid',id
      from unnest(array['artist','ada','ben','third']) id;
    insert into session(id,user_id,token,expires_at) select 's-'||id,id,id,now()+interval '1 hour' from "user";
    insert into creator_page(id,user_id,display_name,is_published,status,bank_account_number,tos)
      values('shop','artist','Shop',true,'open','test','["Original terms"]');
    insert into media(id,owner_user_id,pathname,url,kind,content_type,access)
      values('cover','artist','test','/art','listing','image/webp','public');
    insert into capability_rollout(capability,status) values('notification_outbox','beta'),('listings','beta'),('auctions','beta');
    insert into capability_cohort(capability,creator_page_id,cohort) select capability,'shop','beta' from capability_rollout;`);
  const draft = { id: listing, kind: "adopt", revision: 0, slots: 1, status: "draft", title: "Luna", price: 10,
    cover: "cover", currency: "THB", description: "Moon", rights: "License", days: 5 } as const;
  const summary = () => q(capacityUsageSql("shop", "artist", true, true));
  const detail = async () => (await q<Detail>(detailSql("shop", id, mode, null)))[0];
  const place = (who: typeof ada, x: BidInput, limited = false) => db.transaction(async tx => {
    await tx.execute(lockRoundSql(x.id));
    return (await tx.execute(bidSql(who, x, mode, limited))).rows[0]?.result;
  });
  const cancel = () => q(cancelSql(artist, "shop", { action: "cancel", listing, revision: 2, previous: id }, mode));
  // Test-only clock shift on a disposable database. Bid calculations and
  // resolution guards still run against the actual statement timestamp.
  const shift = (round: string, seconds: number, extra = 0) => pg.exec(`alter table auction disable trigger auction_clock;
    update auction set opened_at=now()-interval '2 hours',original_ends_at=now()+make_interval(secs=>${seconds-extra}),
      ends_at=now()+make_interval(secs=>${seconds}) where id='${round}';
    alter table auction enable trigger auction_clock;`);
  const award = (a: Award, order: string, by?: typeof ada, crash = false) => db.transaction(async tx => {
    await tx.execute(lockCapacitySql(a.page));
    await tx.execute(sql`insert into "order"(id,code,creator_page_id,client_user_id,status,total_cents,deposit_cents,accepted_tos_at,created_at)
      values(${order},${order},${admittedAwardSql(a, by)},${a.buyer},'accepted',${a.price},${a.price},${awardConsentSql(a)},statement_timestamp())`);
    await tx.execute(enqueueOrderSql(order, mode));
    await tx.execute(reserveAwardSql(order, a, mode));
    if (crash) throw new Error("interrupted");
  });
  await q(saveSql(artist, "shop", draft));
  await t.test("one draft, one capacity hold, gated by Pro, REL, listings and a real owner", async () => {
    assert.deepEqual(await q(startSql(artist, "shop", open, id, mode, false)), []);
    assert.deepEqual(await q(startSql(ada, "shop", open, id, mode)), []);
    for (const cap of ["notification_outbox", "listings", "auctions"]) {
      await q(sql`update capability_rollout set status='paused' where capability=${cap}`);
      assert.deepEqual(await q(startSql(artist, "shop", open, id, mode)), []);
      await q(sql`update capability_rollout set status='beta' where capability=${cap}`);
    }
    await q(saveSql(artist, "shop", { ...draft, id: "multi", kind: "ych", slots: 2 }));
    assert.deepEqual(await q(startSql(artist, "shop", { ...open, listing: "multi" }, id, mode)), []);
    assert.deepEqual(await q(startSql(artist, "shop", open, id, mode)), [{ id }]);
    assert.deepEqual(await q(startSql(artist, "shop", open, newId("auc"), mode)), []);
    assert.deepEqual(await q(saveSql(artist, "shop", { ...draft, revision: 2, status: "published" })), []);
    assert.deepEqual(await q(stopSql(artist, "shop", { id: listing, revision: 2, status: "archived" })), []);
    assert.deepEqual(await q(publicSql({ id: listing })), []);
    assert.equal((await q(storefrontSql("shop", mode))).length, 1);
    assert.deepEqual(await summary(), [{ orders: 0, reserved: 1 }]);
    assert.equal((await detail()).price, 10000);
    assert.equal((await detail()).step, 1000);
  });
  await t.test("stale, low, replay, self, invalid session, rate and suspension cannot move price or end", async () => {
    const first = input(0, 100), before = await detail();
    assert.equal(await place({ ...ada, sessionId: ben.sessionId }, first), undefined);
    assert.equal(await place(artist, input(0, 500)), "unavailable");
    assert.equal(await place(ada, input(0, 100), true), "rate");
    assert.equal(await place(ben, input(0, 99)), "low");
    await pg.exec(`update "user" set suspended_at=now() where id='ben'`);
    assert.equal(await place(ben, input(0, 150)), "unavailable");
    await pg.exec(`update "user" set suspended_at=null`);
    assert.equal(await place(ada, first), "accepted");
    assert.equal(await place(ada, first), undefined);
    assert.deepEqual(await q(priorBidSql(ada, first)), [{ result: "accepted" }]);
    assert.deepEqual(await q(priorBidSql(ada, { ...first, amount: 200 })), []);
    assert.equal(await place(ada, input(1, 500)), "leading");
    assert.equal(await place(ben, input(0, 200)), "changed");
    assert.equal(await place(ben, input(1, 109)), "low");
    assert.deepEqual(await cancel(), []);
    assert.equal((await detail()).ends, before.ends);
    await assert.rejects(q(sql`update auction set step_cents=100`));
    await assert.rejects(q(sql`delete from bid`));
    assert.equal((await q(reportSql(ada, id, "Suspicious bidding", mode))).length, 1);
    assert.deepEqual(await q(reportSql(ada, id, "Duplicate report", mode)), []);
  });
  await t.test("final second extends once, bounded at 30 minutes, old outbid calls to action disappear", async () => {
    await shift(id, 1);
    assert.equal(await place(ben, input(1, 110)), "accepted");
    const extended = await detail();
    assert.ok(extended.remaining > 115000 && extended.remaining <= 120000);
    assert.equal(extended.extended, true);
    assert.deepEqual(await q(closeWithoutAwardSql(id, mode)), []);
    await pg.exec("update creator_page set suspended_at=now()");
    try {
      assert.deepEqual(await q(endingSql(id, mode)), []);
      assert.deepEqual(await q(workSql(1, true)), []);
    } finally { await pg.exec("update creator_page set suspended_at=null"); }
    assert.deepEqual(await q(workSql(5, true)), [{ id }]);
    assert.equal((await q(endingSql(id, mode))).length, 1);
    assert.deepEqual(await q(endingSql(id, mode)), []);
    await shift(id, 5, 1799);
    assert.equal(await place(ada, input(2, 200)), "accepted");
    const final = await detail();
    assert.equal(Date.parse(final.ends)-Date.parse(final.original), 1800000);
    assert.ok(final.history.every(h => !h.mine && !("client_user_id" in h)));
    assert.deepEqual(await q(sql`select user_id from notification where type='auction_outbid'`), [{ user_id: "ben" }]);
    assert.equal((await q(sql`select id from domain_event where kind='auction_bid'`)).length, 3);
    assert.equal((await q(sql`select id from notification_delivery where channel='in_app'`)).length, 4);
  });
  const offerId = newId("auc");
  const offer = () => q(startSql(artist, "shop", { action: "offer", previous: id, listing, revision: 2 }, offerId, mode));
  await t.test("after cutoff: winner only, transactional recovery, paused pilot preserves consent and payment review", async () => {
    await shift(id, -1);
    assert.equal(await place(ben, input(3, 400)), "closed");
    assert.deepEqual(await q(workSql(5, false)), [{ id }]);
    await pg.exec(`update capability_rollout set status='paused';update creator_page set tos='["New"]',status='closed'`);
    assert.equal(await detail(), undefined);
    const [a] = await q<Award>(awardSql(id));
    assert.equal(a.buyer, "ada");
    assert.equal(a.price, 20000);
    assert.deepEqual(a.terms, ["Original terms"]);
    assert.deepEqual(await q(closeWithoutAwardSql(id, mode)), []);
    await assert.rejects(award(a, "failed", undefined, true), /interrupted/);
    assert.deepEqual(await q(sql`select id from "order"`), []);
    await award(a, "first");
    assert.deepEqual(await q(sql`select r.reserved_at=o.created_at as exact_start,
        r.expires_at=o.created_at+interval '24 hours' as exact_end, o.accepted_tos_at=b.placed_at as consent
      from "order" o join listing_reservation r on r.order_id=o.id
      join auction_resolution z on z.order_id=o.id join bid b on b.id=z.bid_id where o.id='first'`),
      [{ exact_start: true, exact_end: true, consent: true }]);
    await assert.rejects(award(a, "duplicate"));
    await assert.rejects(q(sql`delete from auction_resolution`));
    assert.deepEqual(await q(awardSql(id)), []);
    assert.deepEqual(await q(existingAwardSql(id, ada)), [{ code: "first" }]);
    assert.deepEqual(await q(existingAwardSql(id, ben)), []);
    assert.deepEqual(await q(sql`select user_id,type from notification where entity_type='auction'`), [{ user_id: "ada", type: "auction_won" }]);
    assert.deepEqual(await summary(), [{ orders: 1, reserved: 0 }]);
    await pg.exec(`update capability_rollout set status='beta';update creator_page set status='open';
      insert into payment_record(id,order_id,amount_cents) values ('report','first',20000);
      update listing_reservation set reserved_at=now()-interval '25 hours',expires_at=now()`);
    assert.equal((await q(sellerSql(artist, "shop")))[0].released, false);
    assert.equal((await q<Participation>(participationSql(ada, mode)))[0].released, false);
    assert.deepEqual(await q(expireSql("first")), []);
    assert.deepEqual(await offer(), []);
    assert.deepEqual(await q(startSql(artist, "shop", { ...open, revision: 2 }, newId("auc"), mode)), []);
    await pg.exec(`update payment_record set rejected_at=now()`);
    assert.equal((await q(sellerSql(artist, "shop")))[0].next_price, 11000);
    assert.equal((await q<Participation>(participationSql(ada, mode)))[0].released, true);
    assert.deepEqual(await q(dueSql(1, null, listing, "else")), []);
    assert.deepEqual(await q(dueSql(1, null, listing, "shop")), [{ id: "first", code: "first" }]);
    await q(expireSql("first"));
    assert.equal((await q(sellerSql(artist, "shop")))[0].next_price, 11000);
  });
  await t.test("private offer expiry never assigns a slot or lets a late accept overwrite a new round", async () => {
    const piece = newId("lst"), first = newId("auc"), second = newId("auc");
    await q(saveSql(artist, "shop", { ...draft, id: piece, kind: "ych" }));
    await q(startSql(artist, "shop", { ...open, listing: piece }, first, mode));
    await place(ada, { ...input(0, 100), id: first });
    await place(ben, { ...input(1, 150), id: first });
    await shift(first, -1);
    const [a] = await q<Award>(awardSql(first));
    await award(a, "unpaid");
    await pg.exec(`update "order" set status='cancelled' where id='unpaid'`);
    await q(startSql(artist, "shop", { action: "offer", previous: first, listing: piece, revision: 2 }, second, mode));
    const [stale] = await q<Award>(awardSql(second, ada));
    assert.equal(stale.price, 10000);
    await shift(second, -1);
    assert.deepEqual(await q(awardSql(second, ada)), []);
    await q(closeWithoutAwardSql(second, mode));
    assert.deepEqual(await q(sql`select outcome,order_id from auction_resolution where auction_id=${second}`), [{ outcome: "lapsed", order_id: null }]);
    assert.deepEqual(await q(sql`select id from notification where entity_id=${second}`), []);
    const third = newId("auc");
    assert.deepEqual(await q(startSql(artist, "shop", { ...open, listing: piece, revision: 3 }, third, mode)), [{ id: third }]);
    await assert.rejects(award(stale, "late", ada));
    assert.deepEqual(await q(sql`select id from "order" where id='late'`), []);
    await shift(third, -1);
    await q(closeWithoutAwardSql(third, mode));
  });
  await t.test("the runner-up opts in at their own price, once, within the original private offer window", async () => {
    assert.deepEqual(await offer(), [{ id: offerId }]);
    assert.deepEqual(await offer(), []);
    assert.deepEqual(await q(storefrontSql("shop", mode)), []);
    assert.deepEqual(await q(detailSql("shop", offerId, mode, ben)), []);
    assert.deepEqual(await q(awardSql(offerId, ada)), []);
    assert.deepEqual(await q(awardSql(offerId)), []);
    assert.ok(!(await q<Participation>(participationSql(ada, mode))).some(row => row.id === offerId));
    const [mine] = await q<Participation>(participationSql(ben, mode));
    assert.equal(mine.id, offerId);
    assert.deepEqual(mine.offer?.terms, ["Original terms"]);
    const [a] = await q<Award>(awardSql(offerId, ben));
    assert.equal(a.price, 11000);
    await assert.rejects(award(a, "wrong", ada));
    await award(a, "second", ben);
    await assert.rejects(award(a, "again", ben));
    assert.deepEqual(await q(sql`select expires_at=a.ends_at as exact from listing_reservation h join auction a
      on a.listing_id=h.listing_id and a.revision=h.revision where h.order_id='second'`), [{ exact: true }]);
    await pg.exec(`update "order" set amount_paid_cents=11000 where id='second'`);
    assert.deepEqual(await q(startSql(artist, "shop", { ...open, revision: 3 }, newId("auc"), mode)), []);
    assert.equal((await q(archiveSql(artist, "shop", { action: "archive", previous: offerId, listing, revision: 3 }))).length, 1);
  });
  await t.test("cancel only before any bid, then reopen; never charge a suspended winner", async () => {
    const draft2 = { ...draft, id: newId("lst") };
    await q(saveSql(artist, "shop", draft2));
    const first = newId("auc"), second = newId("auc"), third = newId("auc");
    await q(startSql(artist, "shop", { ...open, listing: draft2.id }, first, mode));
    assert.equal((await q(cancelSql(artist, "shop", { action: "cancel", previous: first, listing: draft2.id, revision: 2 }, mode))).length, 1);
    await q(startSql(artist, "shop", { ...open, listing: draft2.id, revision: 2 }, second, mode));
    await shift(second, -1);
    assert.equal((await q(closeWithoutAwardSql(second, mode))).length, 1);
    await q(startSql(artist, "shop", { ...open, listing: draft2.id, revision: 3 }, third, mode));
    assert.equal(await place(ada, { ...input(0, 1000000), id: third }), "accepted");
    await shift(third, -1);
    await pg.exec(`update "user" set suspended_at=now() where id='ada'`);
    assert.deepEqual(await q(awardSql(third)), []);
    await q(closeWithoutAwardSql(third, mode));
    assert.deepEqual(await q(sql`select outcome from auction_resolution where auction_id=${third}`), [{ outcome: "blocked" }]);
  });
});
