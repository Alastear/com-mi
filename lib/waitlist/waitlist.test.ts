import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { sql, type SQL } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { newId } from "@/lib/db/id";
import { admittedBuyerSql, capacityUsageSql, lockCapacitySql } from "@/lib/orders/capacity";
import { admittedShopSql } from "@/lib/orders/intake-sql";
import { claimDeliverySql, deadLettersSql, enqueueOrderSql, requeueSql, settleSql, type Lease } from "@/lib/notifications/outbox/sql";
import { runOutbox } from "@/lib/notifications/outbox/worker";
import { sendRequestMail, type Mail } from "@/lib/notifications/outbox/provider";
import { readySql } from "./access";
import { confirmationCode } from "./delivery";
import { clientSql, studioSql, type ClientRow, type StudioRow } from "./read";
import { claimSql, claimedOrderSql, closeSql, confirmEmailSql, expireSql, isLostInvitation, issueSql, joinSql,
  openSql, refillableSql, withdrawSql, type Issued } from "./sql";

const viewer = (id: string) => ({ userId: id, sessionId: `s-${id}` });
const owner = viewer("artist"), buyer = viewer("buyer"), other = viewer("other");
const menu = { shop: "shop", service: "art" };
const round = { ...menu, capacity: 1, hours: 24, previous: null, opening: newId("wop") };

test("WTL: FIFO, private consent, REL and transactional claims", async t => {
  const pg = new PGlite();
  t.after(() => pg.close());
  const db = drizzle(pg);
  const query = async <T extends Record<string, unknown>>(s: SQL) => (await db.execute(s)).rows as T[];
  const dir = new URL("../db/migrations/", import.meta.url);
  for (const name of (await readdir(dir)).filter(f => f.endsWith(".sql")).sort()) {
    if (name.startsWith("0036")) {
      assert.equal((await query(readySql))[0].ready, false);
      assert.deepEqual(await query(capacityUsageSql("shop", "artist", false)), []);
    }
    await pg.exec(await readFile(new URL(name, dir), "utf8"));
  }
  assert.equal((await query(readySql))[0].ready, true);
  await pg.exec(`insert into "user"(id,name,email,email_verified,handle)
    select id,id,id||'@example.org',true,id from unnest(array['artist','buyer','other','last','later','third']) id;
    insert into session(id,user_id,token,expires_at) select 's-'||id,id,id,now()+interval '1 hour' from "user";
    insert into creator_page(id,user_id,display_name,is_published,status) values
      ('shop','artist','Studio',true,'waitlist'),('other','other','Other',true,'waitlist');
    insert into service(id,creator_page_id,slug,title) values ('art','shop','art','Art'),('photo','shop','photo','Photo'),('else','other','else','Else');
    insert into capability_rollout(capability,status) values('notification_outbox','beta'),('waitlist','beta');
    insert into capability_cohort(capability,creator_page_id,cohort) select capability,'shop','beta' from capability_rollout`);
  const mode = "resend";
  const join = (v: typeof owner, email = false) => query<Issued>(joinSql(v, menu, email, mode));
  const row = async (v: typeof owner) => (await query<ClientRow>(clientSql(v, mode, menu)))[0];
  const summary = async () => (await query<StudioRow>(studioSql(owner, mode)))[0];
  const usage = async () => (await query(capacityUsageSql("shop", "artist", true)))[0];
  const sent: Mail[] = [];
  const worker = { mode, query, wait: async () => {}, send: async (mail: Mail) => {
    sent.push(mail); return { status: "sent" } as const;
  } } as const;
  const issue = () => query<Issued>(issueSql("shop", round.opening, mode));
  const claim = (v: typeof owner, invitation: string, code: string, abort = false) => db.transaction(async tx => {
    await tx.execute(lockCapacitySql("shop"));
    const shop = admittedShopSql({ pageId:"shop", ownerId:"artist", buyerId:v.userId, serviceId:"art",
      currency:"THB", sessionId:v.sessionId, waitlist:invitation });
    await tx.execute(sql`insert into "order"(id,code,creator_page_id,client_user_id,service_id)
      values(${code},${code},${shop},${admittedBuyerSql("shop",v.userId,true,invitation)},'art')`);
    await tx.execute(enqueueOrderSql(code, mode));
    await tx.execute(claimSql(code,invitation,mode));
    if (abort) throw new Error("stale brief");
  });

  await t.test("ownership, session, both gates and active-entry uniqueness; no legacy brief bypass", async () => {
    assert.equal((await query<ClientRow>(clientSql(null, mode, menu)))[0].state, "join");
    assert.deepEqual(await join(owner), []);
    assert.deepEqual(await join({ ...buyer, sessionId: other.sessionId }), []);
    assert.deepEqual(await query(joinSql(buyer, { ...menu, service: "else" }, false, mode)), []);
    for (const capability of ["waitlist", "notification_outbox"]) {
      await pg.exec(`update capability_rollout set status='paused' where capability='${capability}'`);
      assert.deepEqual(await join(buyer), []);
      assert.equal((await row(buyer)).state, "paused");
      await pg.exec(`update capability_rollout set status='beta'`);
    }
    const direct = (pageId: string, ownerId: string, serviceId: string) => admittedShopSql({
      pageId,ownerId,serviceId,currency:"THB",buyerId:"buyer",sessionId:"s-buyer" });
    assert.deepEqual(await query(sql`select ${direct("shop","artist","art")} as managed,${direct("other","other","else")} as legacy`),
      [{ managed:null,legacy:"other" }]);
    assert.ok((await join(buyer, true))[0].queued);
    assert.deepEqual(await join(buyer), []);
    assert.equal((await row(other)).entry, null);
    assert.deepEqual(await query(studioSql(other,mode)), []);
    assert.deepEqual(await query(capacityUsageSql("shop", "other", true)), []);
    assert.deepEqual(await usage(), { orders: 0, reserved: 0 });
    assert.equal((await summary()).waiting, 1);
    assert.doesNotMatch(JSON.stringify(await summary()), /buyer|@example|email_hash/);
    assert.equal((await query(sql`select id from "order"`)).length, 0);
  });

  await t.test("confirmed mailbox only, stable verification code, opt-out before send and one notice per hold", async () => {
    const entry = (await row(buyer)).entry!;
    assert.equal((await row(buyer)).email, "pending");
    assert.deepEqual(await query(confirmEmailSql(other, "shop", entry, mode)), []);
    assert.equal((await runOutbox(worker)).sent, 1);
    const secret = "test-only-key";
    const pin = confirmationCode(entry, mode, secret)!;
    assert.match(pin, /^\d{8}$/);
    assert.equal(pin, confirmationCode(entry, mode, secret));
    let body = "";
    const res = await sendRequestMail(sent[0], async (_, init) => {
      body = String(init?.body);
      return Response.json({ id: "accepted" });
    }, { ...process.env, RESEND_API_KEY:"fake",EMAIL_FROM:"test@example.org",BETTER_AUTH_SECRET:secret });
    assert.equal(res.status, "sent");
    assert.ok(body.includes(pin) && body.includes("/my/requests#waitlist") && !body.includes(entry));
    assert.equal((await query(confirmEmailSql(buyer, "shop", entry, mode))).length, 1);
    assert.equal((await row(buyer)).email, "confirmed");
    await join(other,true);
    await join(viewer("third"));
    await join(viewer("last"));
    assert.deepEqual(await query(openSql(other,round,mode)), []);
    assert.equal((await query(openSql(owner,round,mode))).length, 1);
    assert.deepEqual(await query(openSql(owner,{ ...round,opening:newId("wop") },mode)), []);
    assert.equal((await issue()).filter(m => m.queued).length, 1);
    assert.deepEqual(await issue(), []);
    assert.equal((await row(buyer)).state, "invited");
    assert.equal((await row(other)).state, "waiting");
    assert.equal((await summary()).reserved, 1);
    assert.deepEqual(await usage(), { orders: 0, reserved: 1 });
    assert.deepEqual(await query(withdrawSql(other,"shop",entry,true)), []);
    await query(withdrawSql(buyer,"shop",entry,false));
    const report = await runOutbox(worker);
    assert.equal(report.suppressed, 1);
    assert.equal(report.sent, 1);
    assert.deepEqual(await query(sql`select user_id,type,url from notification`),
      [{user_id:"buyer",type:"waitlist_invited",url:"/my/requests#waitlist"}]);
  });

  await t.test("deadline is enforced without cron; expiry and withdrawal advance FIFO, no post-opening entrants", async () => {
    const first = (await row(buyer)).invitation!;
    await join(viewer("later"));
    assert.deepEqual(await query(refillableSql(mode)), []);
    await pg.exec(`update waitlist_invitation set expires_at=now()`);
    assert.equal((await row(buyer)).state, "expired");
    assert.deepEqual(await usage(), { orders: 0, reserved: 0 });
    await assert.rejects(claim(buyer,first,"ABCDEFGH"),isLostInvitation);
    assert.equal((await query(refillableSql(mode))).length, 1);
    await query(expireSql("shop",round.opening));
    assert.deepEqual(await issue(), [{queued:null}]); // No email for an unconfirmed entry.
    const next = await row(other);
    assert.equal(next.state, "invited");
    assert.equal(next.email, "off");
    await query(withdrawSql(other, "shop", next.entry!, true));
    await assert.rejects(claim(other,next.invitation!,"ABCDEFGJ"),isLostInvitation);
    assert.equal((await issue()).length, 1);
    assert.equal((await row(viewer("third"))).state, "invited");
    assert.equal((await summary()).eligible, 1);
    assert.equal((await summary()).waiting, 2);
  });

  await t.test("seat, order and alerts roll back together; retry only recovers this client's order", async () => {
    const third = viewer("third"), invitation = (await row(third)).invitation!;
    await assert.rejects(claim(buyer,invitation,"ABCDEFGK"),isLostInvitation);
    await assert.rejects(claim(third,invitation,"ABCDEFGM",true),/stale brief/);
    assert.equal((await row(third)).state, "invited");
    assert.deepEqual(await query(sql`select id from domain_event where order_id is not null`), []);
    await claim(third,invitation,"ABCDEFGN");
    await assert.rejects(claim(third,invitation,"ABCDEFGP"),isLostInvitation);
    assert.deepEqual(await query(claimedOrderSql(buyer,"art",invitation)), []);
    assert.deepEqual(await query(claimedOrderSql(third,"art",invitation)), [{ code:"ABCDEFGN" }]);
    assert.equal((await summary()).claimed,1);
    assert.deepEqual(await usage(), { orders: 1, reserved: 0 });
    await pg.exec("update \"order\" set status='delivered'");
    assert.deepEqual(await usage(), { orders: 1, reserved: 0 });
    await pg.exec("update \"order\" set status='cancelled'");
    assert.deepEqual(await usage(), { orders: 0, reserved: 0 });
    assert.deepEqual(await issue(), []);
    assert.deepEqual(await query(closeSql(other, round)), []);
    assert.equal((await query(closeSql(owner, round))).length, 1);
    assert.deepEqual(await query(openSql(owner,{...round,opening:newId("wop")},mode)), []);
  });

  await t.test("plan expiry and pending payment freeze quota, beta and paid plans take precedence", async () => {
    await pg.exec(`insert into payment_record(id,order_id,method) values('pending','ABCDEFGN','bank_transfer');
      insert into "order"(id,code,creator_page_id,client_user_id) select 'active'||i,'ACTIVE0'||i,'shop','buyer' from generate_series(1,4) i`);
    const allowed = async (beta = false, converting?: string) =>
      (await query(sql`select ${admittedBuyerSql("shop","buyer",true,converting,beta)} as buyer`))[0].buyer;
    assert.equal(await allowed(), null);
    assert.deepEqual(await usage(), { orders: 5, reserved: 0 });
    assert.equal(await allowed(true), "buyer");
    await pg.exec(`update "user" set plan='pro' where id='artist'`);
    assert.equal(await allowed(), "buyer");
    await pg.exec(`update "user" set plan_until=now() where id='artist'`);
    assert.equal(await allowed(), null);
    const fresh = { ...round, opening:newId("wop"), previous:round.opening, capacity:2 };
    await query(openSql(owner,fresh,mode));
    const allocate = () => query(issueSql("shop",fresh.opening,mode,owner,false));
    assert.deepEqual(await allocate(), []);
    await pg.exec("update payment_record set rejected_at=now()");
    assert.equal((await allocate()).length, 1);
    assert.deepEqual(await usage(), { orders: 4, reserved: 1 });
    assert.equal(await allowed(), null);
    assert.equal(await allowed(false,(await row(viewer("last"))).invitation!), "buyer");
  });

  await t.test("closing and reopening between worker ticks never revives old invitations or emails", async () => {
    const last = viewer("last"), old = (await row(last)).invitation!;
    await pg.exec("update creator_page set status='closed'; update creator_page set status='waitlist'");
    await assert.rejects(claim(last,old,"ABCDEFGQ"),isLostInvitation);
    await query(withdrawSql(last,"shop",(await row(last)).entry!,true));
    await join(last,true);
    await runOutbox(worker);
    await query(confirmEmailSql(last,"shop",(await row(last)).entry!,mode));
    const next = { ...round, opening:newId("wop"), previous:(await summary()).previous, capacity:2 };
    await query(openSql(owner,next,mode));
    await query(issueSql("shop",next.opening,mode));
    assert.equal((await row(last)).state,"invited");
    await pg.exec(`update capability_cohort set version=version+2 where capability='waitlist'`);
    assert.equal((await runOutbox(worker)).suppressed,1);
    assert.equal((await row(last)).state,"expired");
    await pg.exec(`update service set is_active=false where id='art'`);
    assert.equal((await query<ClientRow>(clientSql(last,mode)))[0].title,null);
    assert.equal((await query(withdrawSql(last,"shop",(await query<ClientRow>(clientSql(last,mode)))[0].entry!,true))).length,1);
  });

  await t.test("email retries are audited, then recheck withdrawal, verified address and suspension at dispatch", async () => {
    await pg.exec(`update service set is_active=true where id='art'; update "user" set role='admin' where id='artist'`);
    const last = viewer("last");
    const [{ queued }] = await join(last, true);
    const [lease] = await query<Lease>(claimDeliverySql(mode, queued!));
    await query(settleSql(lease,{status:"dead",code:"configuration"}));
    assert.equal((await query(deadLettersSql(mode,undefined,true)))[0].retryable,true);
    assert.deepEqual(await query(requeueSql(buyer,mode,queued!,0,true)),[]);
    assert.equal((await query(requeueSql(owner,mode,queued!,0,true))).length,1);
    await query(withdrawSql(last,"shop",(await row(last)).entry!,true));
    assert.equal((await runOutbox(worker,queued!)).suppressed,1);
    const [{ queued: changed }] = await join(last, true);
    await pg.exec(`update "user" set email='new@example.org' where id='last'`);
    assert.equal((await runOutbox(worker,changed!)).suppressed,1);
    assert.deepEqual(await query(confirmEmailSql(last,"shop",(await row(last)).entry!,mode)),[]);
    await query(withdrawSql(last,"shop",(await row(last)).entry!,true));
    const [{ queued: blocked }] = await join(last, true);
    await pg.exec(`update creator_page set suspended_at=now() where id='shop';
      update creator_page set suspended_at=null where id='shop'`);
    assert.equal((await runOutbox(worker,blocked!)).suppressed,1);
    assert.equal((await row(last)).email,"off");
  });

  await t.test("multiple seats with the same join time use the entry ID, no late recipient or revival", async () => {
    const secondMenu = { ...menu, service:"photo" };
    const next = { ...round, ...secondMenu, opening:newId("wop"), capacity:2, hours:72 };
    for (const id of ["buyer","last","third"]) await query(joinSql(viewer(id),secondMenu,false,mode));
    await pg.exec(`update waitlist_entry set joined_at=now() where service_id='photo'`);
    const fifo = await query<{ id:string }>(sql`select id from waitlist_entry where service_id='photo' order by id`);
    await query(openSql(owner,next,mode));
    const send = () => query(issueSql("shop",next.opening,mode));
    assert.equal((await send()).length,2);
    assert.deepEqual(await query(sql`select entry_id as id from waitlist_invitation where opening_id=${next.opening}
      and expires_at-issued_at=interval '72 hours' order by slot`),fifo.slice(0,2));
    await query(joinSql(other,secondMenu,false,mode));
    await pg.exec(`update waitlist_invitation set expires_at=now() where opening_id='${next.opening}'`);
    await query(expireSql("shop",next.opening));
    assert.equal((await send()).length,1);
    assert.equal((await query<ClientRow>(clientSql(other,mode,secondMenu)))[0].state,"waiting");
    await pg.exec(`update "user" set suspended_at=now() where id='artist';
      update "user" set suspended_at=null where id='artist'`);
    assert.deepEqual(await query(sql`select id from waitlist_opening where closed_at is null`),[]);
    assert.deepEqual(await send(),[]);
  });
});
