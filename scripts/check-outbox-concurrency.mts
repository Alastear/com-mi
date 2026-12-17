import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { drizzle } from "drizzle-orm/postgres-js";
import { sql, type SQL } from "drizzle-orm";
import { consentSql, scheduleSql } from "../lib/milestones/agreement";
import { commandSql, issuanceSql } from "../lib/milestones/work";
import type { Command } from "../lib/milestones/rules";
import postgres from "postgres";
import { claimDeliverySql, dispatchSql, enqueueOrderSql, requeueSql, settleSql, type Lease } from "../lib/notifications/outbox/sql";
import { completeSql, connectSql, deferSql, disconnectSql, dispatchDiscordSql, reserveTestSql, toggleSql,
  type Dispatch, type Reserved } from "../lib/notifications/discord/sql";
import { sealWebhook } from "../lib/notifications/discord/target";
import { deviceId } from "../lib/notifications/push/device";
import { completePushSql, dispatchPushSql, subscribeSql } from "../lib/notifications/push/sql";
import { sealPush, type Target } from "../lib/notifications/push/target";
import { admittedShopSql, claimedAtSql, lockInviteSql } from "../lib/orders/intake-sql";
import { admittedBuyerSql, lockCapacitySql } from "../lib/orders/capacity";
import { claimSql, claimedOrderSql, expireSql, isLostInvitation, issueSql, joinSql, openSql } from "../lib/waitlist/sql";
import { isNotNullViolation } from "../lib/db/pg-error";
import { admittedListingSql, expireSql as expireListing, publicSql, reserveSql, saveSql, type PublicOffer } from "../lib/listings/sql";
import type { Offer } from "../lib/listings/rules";
import { lockRoundSql } from "../lib/auctions/access";
import { bidSql, startSql } from "../lib/auctions/sql";
import { admittedAwardSql, awardSql, closeWithoutAwardSql, reserveAwardSql, type Award } from "../lib/auctions/settlement";

// Run only against the disposable pg_virtualenv cluster, never DATABASE_URL.
const host = process.env.PGHOST ?? "";
assert.ok(host.startsWith("/") || ["localhost", "127.0.0.1", "::1"].includes(host));
const pg = postgres({ max: 24, connection: { statement_timeout: 15_000 } });
const db = drizzle(pg);
try {
  const [cluster] = await pg`select current_setting('cluster_name') as name, to_regclass('public."user"') as users`;
  assert.equal(cluster.name, "outbox-regression");
  assert.equal(cluster.users, null);
  const dir = new URL("../lib/db/migrations/", import.meta.url);
  for (const name of (await readdir(dir)).filter(n => n.endsWith(".sql")).sort()) {
    await pg.unsafe(await readFile(new URL(name, dir), "utf8")).simple();
  }
  await pg`insert into "user"(id,name,email,email_verified,role) values ('a','A','a@example.invalid',true,'admin'),('b','B','b@example.invalid',true,'user')`;
  await pg`insert into session(id,user_id,token,expires_at) values('sa','a','test',now()+interval '1 hour')`;
  await pg`insert into creator_page(id,user_id,display_name) values('p','a','Shop')`;
  await pg`insert into capability_rollout(capability,status) values('notification_outbox','beta')`;
  await pg`insert into capability_cohort(capability,creator_page_id,cohort) values('notification_outbox','p','beta')`;
  const order = sql`insert into "order"(id,code,creator_page_id,client_user_id) values('one','ABCDEFGH','p','b')`;
  await assert.rejects(db.transaction(async tx => {
    await tx.execute(order);
    await tx.execute(enqueueOrderSql("one", "sandbox"));
    await tx.execute(sql`select 1/0`);
  }));
  assert.equal((await pg`select * from "order"`).length, 0);
  assert.equal((await pg`select * from domain_event`).length, 0);
  await db.execute(order);
  const together = <T,>(action: () => Promise<T>) => Promise.all(Array.from({ length: 10 }, action));
  const results = await together(() => db.execute(enqueueOrderSql("one", "sandbox")).execute());
  assert.equal(results.filter(([r]) => r.managed && r.queued).length, 1);
  assert.equal((await pg`select * from notification where read_at is null`).length, 1);
  assert.equal((await pg`select * from notification_delivery`).length, 2);
  const [first] = await db.execute<Lease>(claimDeliverySql("sandbox"));
  await db.execute(dispatchSql("sandbox", first));
  await pg`update notification_delivery set lease_until=now()-interval '1 second' where id=${first.id}`;
  const claims = await together(() => db.execute<Lease>(claimDeliverySql("sandbox")).execute());
  const jobs = claims.flat();
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].uncertain, true);
  assert.equal((await db.execute(settleSql(first, { status: "sent" }))).length, 0);
  await db.execute(settleSql(jobs[0], { status: "dead", code: "configuration" }));
  const retries = await together(() => db.execute(requeueSql({ userId: "a", sessionId: "sa" }, "sandbox", first.id, 0)).execute());
  assert.equal(retries.flat().length, 1);
  assert.equal((await pg`select * from notification_retry_audit`).length, 1);
  console.log("Passed: transaction rollback, concurrent deduplication, expired lease takeover, fenced acknowledgement and audited retry.");

  const owner = { userId: "a", sessionId: "sa" };
  const connect = async () => {
    const target = sealWebhook({ mode: "sandbox", key: Buffer.alloc(32), origin: "https://example.invalid" },
      "a", "p", `https://discord.com/api/webhooks/123456789012345678/${"x".repeat(64)}`)!;
    assert.equal((await db.execute(connectSql(owner, "sandbox", target))).length, 1);
    return { id: target.id, version: 1 };
  };
  await pg`insert into capability_rollout(capability,status) values('discord','beta')`;
  await pg`insert into capability_cohort(capability,creator_page_id,cohort) values('discord','p','beta')`;
  const connection = await connect();
  const tests = await together(() => db.execute<Reserved>(reserveTestSql(owner, connection, "sandbox", "test")).execute());
  assert.equal(tests.flat().length, 1);
  const [tested] = tests.flat();
  assert.equal((await db.execute(completeSql(tested, { outcome: { status: "simulated" } }))).length, 1);
  assert.equal((await db.execute(toggleSql(owner, tested, true, "sandbox"))).length, 1);

  // Separate leases may be claimed concurrently, but only one can cross the POST boundary.
  const deliveries = await Promise.all(["two", "three"].map(async (id, i) => {
    await pg`insert into "order"(id,code,creator_page_id,client_user_id) values(${id},${i ? "ABCDEFGK" : "ABCDEFGJ"},'p','b')`;
    const [row] = await db.execute(enqueueOrderSql(id, "sandbox", { discord: true }));
    const [lease] = await db.execute<Lease>(claimDeliverySql("sandbox", String(row.discord)));
    assert.equal(lease.channel, "discord");
    const [target] = await db.execute<Dispatch>(dispatchDiscordSql("sandbox", lease));
    return { target, lease };
  }));
  assert.equal(deliveries.filter(d => !d.target.blocked).length, 1);
  const won = deliveries.find(d => !d.target.blocked)!;
  const other = deliveries.find(d => d.target.blocked)!;
  await db.execute(deferSql(other.lease, other.target));
  const [waiting] = await pg`select attempts, uncertain_since from notification_delivery where id=${other.lease.id}`;
  assert.equal(waiting.attempts, 0);
  assert.equal(waiting.uncertain_since, null);
  assert.equal((await db.execute(disconnectSql(owner, won.target))).length, 1);
  const replacement = await connect();
  assert.equal((await db.execute(reserveTestSql(owner, replacement, "sandbox", "during"))).length, 0);
  await db.execute(completeSql(won.target, { outcome: { status: "retry", code: "rate_limited", delay: 60 }, cooldown: 60 }, won.lease));
  assert.equal((await db.execute(reserveTestSql(owner, replacement, "sandbox", "after"))).length, 0);
  const [fresh] = await pg`select verified_at, last_error_code from discord_connection`;
  assert.equal(fresh.verified_at, null);
  assert.equal(fresh.last_error_code, null);
  console.log("Passed: concurrent Discord tests and sends, cooldown across reconnect and stale response isolation.");

  await pg`insert into capability_rollout(capability,status) values('web_push','beta')`;
  await pg`insert into capability_cohort(capability,creator_page_id,cohort) values('web_push','p','beta')`;
  const sessions = await pg`insert into session(id,user_id,token,expires_at)
    select 'device-'||n,'a','fixture-'||n,now()+interval '1 hour' from generate_series(1,10) n returning id`;
  const subscriptions = await Promise.all(sessions.map(({ id }, i) => db.transaction(async tx => {
    const viewer = { userId: "a", sessionId: id };
    const target = sealPush({ mode: "sandbox", key: Buffer.alloc(32) }, viewer, "p", deviceId(String(i).repeat(64))!, null)!;
    const [lock, clean, insert] = subscribeSql(viewer, "sandbox", target);
    await tx.execute(lock);
    await tx.execute(clean);
    return tx.execute(insert);
  })));
  assert.equal(subscriptions.flat().length, 5);
  await pg`insert into "order"(id,code,creator_page_id,client_user_id) values('four','ABCDEFGM','p','b')`;
  const enqueues = await together(() => db.execute(enqueueOrderSql("four", "sandbox", { push: true })).execute());
  const pushIds = enqueues.flatMap(([r]) => r.push as string[]);
  assert.equal(new Set(pushIds).size, 5);
  assert.equal(pushIds.length, 5);
  const [lease] = await db.execute<Lease>(claimDeliverySql("sandbox", pushIds[0]));
  const destinations = await together(() => db.execute<Target>(dispatchPushSql("sandbox", lease)).execute());
  assert.equal(destinations.flat().length, 1);
  const [pushed] = destinations.flat();
  const acknowledgements = await together(() => db.execute(completePushSql(pushed, { status: "simulated" }, lease)).execute());
  assert.equal(acknowledgements.flat().length, 1);
  await pg`delete from session where id like 'device-%'`;
  assert.equal((await pg`select * from push_subscription`).length, 0);
  console.log("Passed: ten concurrent opt-ins respect five slots, one fan-out, fenced push dispatch and session revocation.");

  await pg`update creator_page set is_published=true where id='p'`;
  await pg`insert into service(id,creator_page_id,slug,title) values ('s','p','art','Art')`;
  await pg`insert into order_invite(id,token,creator_page_id,service_id,created_by_user_id,email)
    values ('i','token','p','s','a','b@example.invalid')`;
  await pg`insert into order_invite_revision(id,invite_id,created_by_user_id,lines,subtotal_cents,total_cents,delivery_days,revisions_included)
    values ('rev','i','a','[]',5000,5000,7,1)`;
  await pg`insert into order_invite_claim(id,invite_id,revision_id,user_id,claimed_at)
    values ('c','i','rev','b','2026-12-16T05:07:31.654321Z')`;
  const invite = { id: "i", revisionId: "rev", claimId: "c" };
  const admitted = admittedShopSql({ ownerId: "a", buyerId: "b", sessionId: "sa", serviceId: "s", pageId: "p", invite });
  const confirmations = await Promise.allSettled(Array.from({ length: 10 }, (_, i) => db.transaction(async tx => {
    await tx.execute(lockCapacitySql("p"));
    await tx.execute(lockInviteSql("i"));
    const id = `invited-${i}`;
    await tx.execute(sql`insert into "order"(id,code,creator_page_id,client_user_id,accepted_tos_at)
      values(${id},${id},${admitted},'b',${claimedAtSql(invite)})`);
    await tx.execute(sql`update order_invite set confirmed_at=now(),order_id=${id} where id='i'`);
  })));
  assert.equal(confirmations.filter(r => r.status === "fulfilled").length, 1);
  for (const result of confirmations) {
    if (result.status === "rejected") assert.ok(isNotNullViolation(result.reason, "order", "creator_page_id"));
  }
  assert.equal((await pg`select id from "order" where id like 'invited-%'`).length, 1);
  const [consent] = await pg`select o.accepted_tos_at=c.claimed_at as preserved from order_invite i
    join "order" o on o.id=i.order_id join order_invite_claim c on c.invite_id=i.id where i.id='i'`;
  assert.equal(consent.preserved, true);
  console.log("Passed: ten concurrent confirmations create one order with the original consent timestamp.");

  // Put one Free slot back in play. Force the real five-order ceiling even during free Pro beta.
  await pg`update "order" set status='completed' where id like 'invited-%'`;
  await pg`insert into session(id,user_id,token,expires_at) values('sb','b','buyer',now()+interval '1 hour')`;
  const intake = { pageId: "p", serviceId: "s", ownerId: "a", buyerId: "b", sessionId: "sb", currency: "THB" };
  const submit = (id: string, waitlist?: string) => db.transaction(async tx => {
    await tx.execute(lockCapacitySql("p"));
    const shop = admittedShopSql({ ...intake, waitlist });
    const buyer = admittedBuyerSql("p", "b", true, waitlist, false);
    await tx.execute(sql`insert into "order"(id,code,creator_page_id,client_user_id,service_id)
      values(${id},${id},${shop},${buyer},'s')`);
    await tx.execute(enqueueOrderSql(id, "sandbox"));
    if (waitlist) await tx.execute(claimSql(id, waitlist, "sandbox"));
  });
  const race = async (prefix: string, waitlist?: string) => {
    const attempts = await Promise.allSettled(Array.from({ length: 10 }, (_, n) => submit(`${prefix}-${n}`, waitlist)));
    assert.equal(attempts.filter(a => a.status === "fulfilled").length, 1);
    for (const a of attempts) if (a.status === "rejected") {
      assert.ok(isNotNullViolation(a.reason, "order", "client_user_id") || (waitlist && isLostInvitation(a.reason)));
    }
  };
  await race("direct");
  assert.equal((await pg`select id from "order" where status='requested'`).length, 5);
  await pg`update creator_page set status='waitlist' where id='p'`;
  await pg`insert into capability_rollout(capability,status) values('waitlist','beta')`;
  await pg`insert into capability_cohort(capability,creator_page_id,cohort) values('waitlist','p','beta')`;
  const menu = { shop: "p", service: "s" };
  const client = { userId: "b", sessionId: "sb" };
  const joins = await together(() => db.transaction(async tx => {
    await tx.execute(lockCapacitySql("p"));
    return tx.execute(joinSql(client, menu, true, "sandbox"));
  }));
  assert.equal(joins.flat().length, 1);
  assert.equal((await pg`select id from domain_event where kind='waitlist_confirm'`).length, 1);
  const rounds = await together(() => db.transaction(async tx => {
    await tx.execute(lockCapacitySql("p"));
    return tx.execute<{ id: string }>(openSql(owner, { ...menu, capacity: 1, hours: 24, previous: null,
      opening: crypto.randomUUID() }, "sandbox"));
  }));
  assert.equal(rounds.flat().length, 1);
  const opening = rounds.flat()[0].id;
  const refill = () => db.transaction(async tx => {
    await tx.execute(lockCapacitySql("p"));
    await tx.execute(expireSql("p", opening));
    return tx.execute(issueSql("p", opening, "sandbox", owner, false));
  });
  assert.equal((await refill()).length, 0);
  await pg`update "order" set status='completed' where id like 'direct-%'`;
  assert.equal((await together(refill)).flat().length, 1);
  assert.equal((await pg`select id from notification where type='waitlist_invited'`).length, 1);
  const [seat] = await pg`select id from waitlist_invitation where opening_id=${opening}`;
  await race("claim", seat.id);
  const [original] = await db.execute(claimedOrderSql(client, "s", seat.id));
  assert.match(String(original.code), /^claim-/);
  assert.equal((await pg`select id from domain_event where order_id like 'claim-%'`).length, 1);
  assert.equal((await pg`select id from "order" where status='requested'`).length, 5);
  console.log("Passed: ten parallel direct orders, joins, openings, refills and claims share the last Free slot, with one receipt each.");

  await pg`update creator_page set status='open',bank_account_number='test' where id='p'`;
  await pg`insert into capability_rollout(capability,status) values('listings','beta')`;
  await pg`insert into capability_cohort(capability,creator_page_id,cohort) values('listings','p','beta')`;
  await pg`insert into media(id,owner_user_id,kind,content_type,pathname,url) values('cover','a','listing','image/webp','test','/cover')`;
  await pg`insert into "user"(id,name,email) select 'fan-'||n,'Fan','fan'||n||'@example.invalid' from generate_series(1,20) n`;
  await pg`insert into session(id,user_id,token,expires_at) select 's-'||id,id,id,now()+interval '1 hour' from "user" where id like 'fan-%'`;
  const fixed: Offer = { id: "adopt", kind: "adopt", slots: 1, revision: 0, status: "published",
    title: "Adopt", description: "One", rights: "Personal", cover: "cover", currency: "THB", days: 3, price: 500 };
  const publish = (offer: Offer) => db.transaction(async tx => {
    await tx.execute(lockCapacitySql("p"));
    return tx.execute(saveSql(owner, "p", offer, false));
  });
  await publish(fixed);
  await publish({ ...fixed, id: "ych", kind: "ych", slots: 3 });
  const publishes = await Promise.all(Array.from({ length: 20 }, (_, n) => publish({ ...fixed, id: `extra-${n}` })));
  assert.equal(publishes.flat().length, 1);
  const buy = (offer: PublicOffer, n: number) => db.transaction(async tx => {
    const userId = `fan-${n}`, id = `sale-${offer.id}-${n}`;
    const x = { ...offer, request: id };
    await tx.execute(lockCapacitySql("p"));
    const shop = admittedListingSql({ userId, sessionId: `s-${userId}` }, x, "p", "a");
    await tx.execute(sql`insert into "order"(id,code,creator_page_id,client_user_id,status,total_cents,deposit_cents)
      values(${id},${id},${shop},${admittedBuyerSql("p", userId, true, undefined, false)},'accepted',50000,50000)`);
    await tx.execute(enqueueOrderSql(id, "sandbox"));
    await tx.execute(reserveSql(id, userId, x));
  });
  const [adopt] = await db.execute<PublicOffer>(publicSql({ id: "adopt" }));
  await assert.rejects(buy(adopt, 1), e => isNotNullViolation(e, "order", "client_user_id"));
  await pg`update "order" set status='completed' where status='requested'`;
  for (const id of ["adopt", "ych"]) {
    const [offer] = await db.execute<PublicOffer>(publicSql({ id }));
    const attempts = await Promise.allSettled(Array.from({ length: 20 }, (_, n) => buy(offer, n + 1)));
    assert.equal(attempts.filter(a => a.status === "fulfilled").length, offer.slots);
    for (const a of attempts) if (a.status === "rejected") assert.ok(isNotNullViolation(a.reason, "listing_reservation", "slot"));
  }
  assert.equal((await pg`select id from "order" where id like 'sale-%'`).length, 4);
  assert.equal((await pg`select id from domain_event where order_id like 'sale-%'`).length, 4);
  // Race a previously selected expiry against a transaction that hasn't yet
  // committed its payment report. A fresh post-lock snapshot must see the report.
  const [{ order_id: held }] = await pg`select order_id from listing_reservation where listing_id='adopt'`;
  const expire = () => db.transaction(async tx => {
    await tx.execute(sql`select id from "order" where id=${held} for update`);
    return tx.execute(expireListing(held));
  });
  let sweep: ReturnType<typeof expire> | undefined;
  await pg.begin(async tx => {
    await tx`select id from "order" where id=${held} for update`;
    await tx`insert into payment_record(id,order_id,amount_cents) values('report',${held},50000)`;
    await tx`update listing_reservation set reserved_at=now()-interval '25 hours',expires_at=now() where order_id=${held}`;
    sweep = expire();
  });
  assert.equal((await sweep)?.length, 0);
  assert.equal((await pg`update "order" set status='cancelled' where id=${held} returning id`).length, 0);
  await pg`update payment_record set rejected_at=now() where id='report'`;
  assert.equal((await together(expire)).flat().length, 2); // one bell per party
  assert.equal((await pg`select id from message where order_id=${held} and event_type='status_changed'`).length, 1);
  console.log("Passed: 20 concurrent publications, 20 Adopt buyers and 20 YCH buyers; pending money blocks expiry and cancellation.");

  await pg`insert into capability_rollout(capability,status) values('auctions','beta')`;
  await pg`insert into capability_cohort(capability,creator_page_id,cohort) values('auctions','p','beta')`;
  await publish({ ...fixed, id: "piece", status: "draft" });
  const round = "auction";
  const opened = await together(() => db.transaction(async tx => {
    await tx.execute(lockCapacitySql("p"));
    return tx.execute(startSql(owner, "p", { action: "open", listing: "piece", revision: 1, start: 50, step: 5, hours: 1 }, round, "sandbox"));
  }));
  assert.equal(opened.flat().length, 1);
  const bid = (n: number, version: number, request = crypto.randomUUID()) =>
    bidSql({ userId: `fan-${n}`, sessionId: `s-fan-${n}` },
      { id: round, version, amount: 100+10*version, request, agreed: true }, "sandbox");
  const compete = (n: number, version: number, request?: ReturnType<typeof crypto.randomUUID>) => db.transaction(async tx => {
    await tx.execute(lockRoundSql(round));
    return tx.execute(bid(n, version, request));
  });
  const bids = (await Promise.all(Array.from({ length: 20 }, (_, n) => compete(n+1, 0)))).flat();
  assert.equal(bids.filter(b => b.result === "accepted").length, 1);
  assert.equal(bids.filter(b => b.result === "changed").length, 19);
  const [{ client_user_id: leader }] = await pg`select client_user_id from bid where result='accepted'`;
  const challenger = leader === "fan-1" ? 2 : 1;
  const retry = crypto.randomUUID();
  assert.equal((await together(() => compete(challenger, 1, retry))).flat().length, 1);
  const moveClock = (seconds: number) => pg.begin(async tx => {
    await tx`alter table auction disable trigger auction_clock`;
    await tx`update auction set opened_at=now()-interval '1 hour',
      original_ends_at=now()+make_interval(secs=>${seconds}),ends_at=now()+make_interval(secs=>${seconds})`;
    await tx`alter table auction enable trigger auction_clock`;
  });
  await moveClock(5);
  const close = () => db.transaction(async tx => {
    await tx.execute(lockRoundSql(round));
    return tx.execute(closeWithoutAwardSql(round, "sandbox"));
  });
  let competingClose: ReturnType<typeof close> | undefined;
  await db.transaction(async tx => {
    await tx.execute(lockRoundSql(round));
    competingClose = close();
    assert.equal((await tx.execute(bid(3, 2)))[0].result, "accepted");
  });
  assert.equal((await competingClose)?.length, 0);
  assert.equal((await pg`select id from auction where version=3 and ends_at>now()+interval '110 seconds'`).length, 1);
  await moveClock(-1);
  const [winner] = await db.execute<Award>(awardSql(round));
  assert.equal(winner.buyer, "fan-3");
  const resolve = () => db.transaction(async tx => {
    const id = crypto.randomUUID();
    await tx.execute(lockCapacitySql("p"));
    await tx.execute(sql`insert into "order"(id,code,creator_page_id,client_user_id,status,total_cents,deposit_cents,created_at)
      values(${id},${id},${admittedAwardSql(winner)},${winner.buyer},'accepted',${winner.price},${winner.price},statement_timestamp())`);
    await tx.execute(enqueueOrderSql(id, "sandbox"));
    return tx.execute(reserveAwardSql(id, winner, "sandbox"));
  }).catch(error => {
    if (!isNotNullViolation(error, "order", "creator_page_id")) throw error;
    return [];
  });
  const [awards, late, empty] = await Promise.all([together(resolve), together(() => compete(4, 3)), together(close)]);
  assert.equal(awards.flat().length, 1);
  assert.equal(late.flat().filter(b => b.result === "closed").length, 10);
  assert.equal(empty.flat().length, 0);
  assert.equal((await pg`select * from auction_resolution where outcome='won'`).length, 1);
  assert.equal((await pg`select * from listing_reservation where listing_id='piece'`).length, 1);
  assert.equal((await pg`select o.id from "order" o join listing_reservation r on r.order_id=o.id
    where r.listing_id='piece' and r.reserved_at=o.created_at and r.expires_at=o.created_at+interval '24 hours'`).length, 1);
  assert.equal((await pg`select * from notification where entity_type='auction'`).length, 1);
  assert.equal((await pg`select * from domain_event where kind='auction_closed'`).length, 1);
  console.log("Passed: 20 simultaneous bids, retries, extension vs close and 10 award workers racing late bids produce one winner, slot and receipt.");

  await pg`insert into capability_rollout(capability,status) values('milestones','beta')`;
  await pg`insert into capability_cohort(capability,creator_page_id,cohort) values('milestones','p','beta')`;
  const code = "MH23FGKW", agreement = "mil_concurrent", job = "multi";
  const terms = [1,2].map(day=>({label:`Phase ${day}`, scope:"Artwork", criteria:"Approved preview", day, revisions:1, amountCents:25000}));
  await pg`insert into "order"(id,code,creator_page_id,client_user_id,status) values(${job},${code},'p','b','quoted')`;
  await pg`insert into order_quote(id,order_id,created_by_user_id,lines,subtotal_cents,total_cents)
    values(${agreement},${job},'a',${JSON.stringify(terms)}::jsonb,50000,50000)`;
  await db.execute(scheduleSql(agreement,terms));
  const locked = (query: SQL, money=false) => db.transaction(async tx => {
    await tx.execute(sql`select id from "order" where id=${job} for update`);
    const result=await tx.execute(query);
    if (money) await tx.execute(sql`update "order" set amount_paid_cents=(select coalesce(sum(amount_cents),0)
      from payment_record where order_id=${job} and verified_at is not null and voided_at is null and rejected_at is null) where id=${job}`);
    return result;
  });
  assert.equal((await together(()=>locked(consentSql(client,job,agreement)))).flat().length,1);
  const step = (x: Command, v=owner) => locked(commandSql(v,job,x,"sandbox"));
  const base = {code,agreement,position:1};
  await step({...base,version:0,action:"start"});
  await pg`insert into media(id,owner_user_id,order_id,kind,access,pathname,url,content_type,status,is_watermarked)
    values('preview-m','a',${job},'wip','private','mil/preview','','image/webp','linked',true),
      ('file-m','a',${job},'milestone','private','mil/file','','image/png','linked',false)`;
  await pg`insert into delivery(id,order_id,media_ids) values('msd_one',${job},'["file-m"]')`;
  await step({...base,version:1,action:"submit",delivery:"msd_one",preview:"preview-m",files:["file-m"]});
  const approve = () => step({...base,version:2,action:"approve",preview:"preview-m"},client);
  assert.equal((await together(approve)).flat().length,1);
  assert.equal((await step({...base,version:2,action:"recall"})).length,0);
  const release = () => step({...base,version:3,action:"release"});
  const report = (id:string) => locked(sql`insert into payment_record(id,order_id,amount_cents) values(${id},${job},25000)`);
  const verify = (id:string) => locked(sql`update payment_record set verified_at=statement_timestamp(),verified_by_user_id='a'
    where id=${id} and verified_at is null and rejected_at is null returning id`,true);
  await report("mil-report");
  const reject = () => locked(sql`update payment_record set rejected_at=statement_timestamp(),rejected_by_user_id='a'
    where id='mil-report' and verified_at is null and rejected_at is null returning id`,true);
  const [accepted, rejected] = await Promise.all([together(()=>verify("mil-report")),together(reject)]);
  assert.equal(accepted.flat().length+rejected.flat().length,1);
  const confirmed = accepted.flat().length ? "mil-report" : "mil-retry";
  if (confirmed==="mil-retry") {
    assert.equal((await release()).length,0);
    await report(confirmed);
    await verify(confirmed);
  }
  await assert.rejects(db.transaction(async tx => {
    await tx.execute(sql`select id from "order" where id=${job} for update`);
    const writes = await tx.execute(commandSql(owner,job,{...base,version:3,action:"release"},"sandbox"));
    assert.equal(writes.length,1);
    throw new Error("interrupted milestone release");
  }), /interrupted milestone release/);
  assert.equal((await pg`select * from milestone_delivery where order_id=${job}`).length,0);
  assert.equal((await pg`select * from delivery where order_id=${job} and released_at is not null`).length,0);
  assert.equal((await pg`select * from domain_event where order_id=${job} and kind='milestone'`).length,3);
  const undo = () => locked(sql`update payment_record set voided_at=statement_timestamp()
    where id=${confirmed} and voided_at is null returning id`,true);
  const [voids, releases] = await Promise.all([together(undo),together(release)]);
  assert.equal(voids.flat().length,1);
  assert.ok(releases.flat().length<=1);
  const download = () => locked(issuanceSql(client,job,"msd_one","file-m",new Date(Date.now()+900000).toISOString()));
  assert.equal((await download()).length,0);
  await report("mil-replacement");
  const [repairs] = await Promise.all([together(()=>verify("mil-replacement")),together(release)]);
  assert.equal(repairs.flat().length,1);
  await together(release);
  assert.equal((await pg`select * from milestone_delivery where order_id=${job}`).length,1);
  assert.equal((await pg`select * from payment_allocation where order_id=${job}`).length,2);
  assert.equal((await pg`select * from message where order_id=${job} and event_data->>'action'='release'`).length,1);
  assert.equal((await pg`select * from domain_event e join notification_delivery r on r.event_id=e.id
    where e.order_id=${job} and e.kind='milestone' and r.channel='in_app' and r.status='sent'`).length,4);
  assert.equal((await pg`select * from "order" where id=${job} and amount_paid_cents=25000 and status='in_progress'`).length,1);
  assert.equal((await download()).length,1);
  // Start new URL requests while the correction holds the order lock. The old
  // receipt must survive, but no queued reader can use the pre-void balance.
  let queued: Promise<Awaited<ReturnType<typeof download>>[]> | undefined;
  await db.transaction(async tx => {
    await tx.execute(sql`select id from "order" where id=${job} for update`);
    await tx.execute(sql`update payment_record set voided_at=statement_timestamp() where id='mil-replacement'`);
    queued = together(download);
    await tx.execute(sql`update "order" set amount_paid_cents=0 where id=${job}`);
  });
  assert.ok(queued);
  assert.equal((await queued).flat().length,0);
  assert.equal((await pg`select * from delivery_issuance where delivery_id='msd_one'`).length,1);
  console.log("Passed: concurrent milestone consent, verify/reject, void vs release, replacement transfers and download fencing.");
} finally {
  await pg.end();
}
