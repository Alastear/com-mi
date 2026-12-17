import assert from "node:assert/strict";
import { test } from "node:test";
import { readFile, readdir } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { sql, type SQL } from "drizzle-orm";
import { discordConfig, sealWebhook, webhookPath } from "./discord/target";
import { sendDiscord, type Post } from "./discord/provider";
import { completeSql, connectSql, disconnectSql, discordViewSql, reserveTestSql, toggleSql, type Reserved } from "./discord/sql";
import { claimDeliverySql, deadLettersSql, enqueueOrderSql, healthSql, orderStoreSql, requeueSql, type Lease, type Receipt } from "./outbox/sql";
import { runOutbox } from "./outbox/worker";

const env = { ...process.env, APP_ENV: "production", VERCEL_ENV: "production", NOTIFICATION_OUTBOX: "resend",
  DISCORD_DELIVERY: "webhook", DISCORD_WEBHOOK_KEY_V1: Buffer.alloc(32, 1).toString("base64"),
  NEXT_PUBLIC_APP_URL: "https://app.example.invalid" };
const real = discordConfig(env)!;
const sandbox = discordConfig({ ...env, APP_ENV: "development", VERCEL_ENV: "preview",
  DISCORD_DELIVERY: "sandbox", NOTIFICATION_OUTBOX: "sandbox" })!;
const token = "fake-token_".repeat(6);
const url = `https://discord.com/api/webhooks/123456789012345678/${token}`;
const target = sealWebhook(real, "artist", "shop", url)!;
const reply = (status: number, data: unknown = {}, headers = {}) => ({ status, body: JSON.stringify(data), headers: new Headers(headers) });

test("DSC: authenticated encryption binds the target to one owner, shop, mode and connection", () => {
  assert.equal(sandbox.mode, "sandbox");
  for (const override of [{ VERCEL_ENV: "preview" }, { APP_ENV: "staging" }, { NOTIFICATION_OUTBOX: "" },
    { DISCORD_WEBHOOK_KEY_V1: "bad" }, { DISCORD_DELIVERY: "sandbox" }, { NEXT_PUBLIC_APP_URL: "http://example.com" }]) {
    assert.equal(discordConfig({ ...env, ...override }), null);
  }
  for (const bad of [url.replace("https:", "http:"), url.replace("discord.com", "discord.com.example.invalid"),
    url.replace("discord.com", "example.com@discord.com"), url.replace("discord.com", "discord.com:443"),
    url + "?wait=false", url + "#fragment", url + "/slack", url + "\n", url.replace("/api", "/x/../api"), url.replace("fake", "%2f")]) {
    assert.equal(sealWebhook(real, "a", "b", bad), null);
  }
  assert.equal(JSON.stringify(target).includes(token), false);
  assert.notEqual(sealWebhook(real, "artist", "shop", url)!.encrypted_target, target.encrypted_target);
  assert.ok(webhookPath(real, target)?.endsWith("?wait=true"));
  for (const tamper of [{ owner_user_id: "other" }, { creator_page_id: "other" }, { id: "copied" },
    { encrypted_target: target.encrypted_target.slice(4) }, { key_version: 2 }, { mode: "sandbox" }, { suffix: "0000" }]) {
    assert.equal(webhookPath(real, { ...target, ...tamper }), null);
  }
  assert.equal(webhookPath(sandbox, target), null);
});

test("DSC: inert sandbox, strict payload, no redirect or replay on ambiguous responses", async () => {
  const calls: string[] = [];
  const post: Post = async (path, body) => {
    assert.equal(path, `/api/v10/webhooks/123456789012345678/${token}?wait=true`);
    calls.push(body);
    return reply(200, { id: "2345" });
  };
  const mock = sealWebhook(sandbox, "artist", "shop", url)!;
  assert.equal((await sendDiscord(sandbox, mock, "en", null, 1, post)).outcome.status, "simulated");
  assert.equal((await sendDiscord(real, target, "en", "@everyone", 1, post)).outcome.status, "dead");
  assert.equal(calls.length, 0);
  await sendDiscord(real, target, "th", null, 1, post);
  await sendDiscord(real, target, "en", "ABCDEFGH", 1, post);
  assert.match(JSON.parse(calls[0]).content, /ทดสอบ/);
  assert.deepEqual(JSON.parse(calls[1]), { content: "com-mi · New request #ABCDEFGH\n<https://app.example.invalid/orders/ABCDEFGH>",
    allowed_mentions: { parse: [] }, flags: 4 });
  for (const status of [302, 500, 408, 204, 200]) {
    let sent = 0;
    const res = await sendDiscord(real, target, "en", "ABCDEFGH", 1, async () => {
      sent++;
      return reply(status, { error: url }, { location: "https://example.invalid" });
    });
    assert.equal(sent, 1);
    assert.equal(res.outcome.status, "dead");
    assert.ok(!JSON.stringify(res).includes(token));
  }
  const timeout = await sendDiscord(real, target, "en", null, 1, async () => { throw new DOMException(url, "TimeoutError"); });
  assert.deepEqual(timeout.outcome, { status: "dead", code: "timeout", uncertain: true });
  const busy = await sendDiscord(real, target, "en", null, 5, async () => reply(429, { retry_after: 3.7 }, { "retry-after": "80" }));
  assert.equal(busy.outcome.status, "dead");
  assert.equal(busy.cooldown, 80);
});

test("DSC: pilot settings, transactional fan-out, revalidation, throttling and crash recovery", async t => {
  const pg = new PGlite();
  t.after(() => pg.close());
  const db = drizzle(pg);
  const query = async <T extends Record<string, unknown>>(s: SQL) => (await db.execute(s)).rows as T[];
  const dir = new URL("../db/migrations/", import.meta.url);
  for (const name of (await readdir(dir)).filter(f => f.endsWith(".sql")).sort()) {
    if (name.startsWith("0034")) assert.equal((await query(orderStoreSql("shop", { discord: true })))[0].discord, false);
    await pg.exec(await readFile(new URL(name, dir), "utf8"));
  }
  await pg.exec(`insert into "user"(id,name,email,role) values ('artist','A','a@example.invalid','user'),
    ('other','O','o@example.invalid','user'),('buyer','B','b@example.invalid','admin');
    insert into session(id,user_id,token,expires_at) select 's-'||id,id,id,now()+interval '1 hour' from "user";
    insert into creator_page(id,user_id,display_name) values('shop','artist','Shop'),('other','other','Other');
    insert into capability_rollout(capability,status) values('notification_outbox','beta'),('discord','beta');
    insert into capability_cohort(capability,creator_page_id,cohort)
      select capability,id,'beta' from capability_rollout cross join creator_page`);
  const owner = { userId: "artist", sessionId: "s-artist" }, other = { userId: "other", sessionId: "s-other" };
  const conn = { id: target.id, version: 1 };
  const request = (code: string) => sql`insert into "order"(id,code,creator_page_id,client_user_id) values(${code},${code},'shop','buyer')`;
  const create = async (code: string) => {
    await query(request(code));
    const [receipt] = await query<Receipt>(enqueueOrderSql(code, "resend", { discord: true }));
    assert.equal(receipt.queued, null); // Discord is independent of email verification and consent.
    return receipt.discord!;
  };
  const calls: string[] = [];
  const worker = { mode: "resend" as const, query, discord: real, wait: async () => {}, send: async () => assert.fail("unexpected email"),
    post: async (_: string, body: string) => { calls.push(body); return reply(200, { id: "123" }); } };
  const inspect = async (id: string) => (await query(sql`select * from notification_delivery where id=${id}`))[0];
  const expire = async () => pg.exec(`update discord_bucket set "until"=now()-interval '1 second';
    update notification_delivery set next_attempt_at=now(),lease_until=case when status='sending' then now()-interval '1 second' end`);

  await t.test("both gates, ownership, fresh session, explicit test and a separate opt-in are required", async () => {
    await pg.exec("update capability_rollout set status='paused' where capability='notification_outbox'");
    assert.deepEqual(await query(connectSql(owner, "resend", target)), []);
    await pg.exec("update capability_rollout set status='beta'");
    assert.deepEqual(await query(connectSql(other, "resend", target)), []);
    assert.equal((await query(connectSql(owner, "resend", target))).length, 1);
    assert.deepEqual(await query(connectSql(owner, "resend", target)), []);
    assert.deepEqual(await query(disconnectSql(other, conn)), []);
    assert.deepEqual(await query(reserveTestSql(other, conn, "resend", "bad")), []);
    assert.deepEqual(await query(discordViewSql({ ...owner, sessionId: "s-other" }, "resend")), []);
    const view = (await query(discordViewSql(owner, "resend")))[0];
    assert.equal(view.suffix, "5678");
    assert.doesNotMatch(JSON.stringify(view), /fake-token|encrypted|bucket|123456789/);
    assert.equal((await query(discordViewSql(other, "resend")))[0].id, null);
    assert.deepEqual(await query(toggleSql(owner, conn, true, "resend")), []);
    assert.equal(await create("ABCDEFGH"), null);
    const [test] = await query<Reserved>(reserveTestSql(owner, conn, "resend", "test"));
    assert.deepEqual(await query(reserveTestSql(owner, conn, "resend", "duplicate")), []);
    await query(completeSql(test, await sendDiscord(real, test, "th", null, 1, worker.post)));
    assert.equal(await create("ABCDEFGJ"), null);
    conn.version++;
    assert.equal((await query(toggleSql(owner, conn, true, "resend"))).length, 1);
    conn.version++;
    assert.equal(calls.length, 1);
  });
  await t.test("one channel receipt per committed request, no historic replay or sandbox promotion", async () => {
    await assert.rejects(db.transaction(async tx => {
      await tx.execute(request("ABCDEFGK"));
      await tx.execute(enqueueOrderSql("ABCDEFGK", "resend", { discord: true }));
      throw new Error("abort");
    }), /abort/);
    assert.deepEqual(await query(sql`select * from notification_delivery where channel='discord'`), []);
    const id = await create("ABCDEFGK");
    assert.equal((await query(enqueueOrderSql("ABCDEFGK", "resend", { discord: true })))[0].discord, null);
    assert.equal((await runOutbox({ ...worker, mode: "sandbox", discord: sandbox }, id)).simulated, 0);
    assert.equal((await runOutbox(worker, id)).sent, 1);
    assert.equal((await runOutbox(worker, id)).sent, 0);
    assert.ok((await inspect(id)).accepted_at);
    assert.equal(calls.length, 2);
  });
  await t.test("disable/re-enable, cancellation, suspension and either rollout generation invalidate old sends", async () => {
    const id = await create("ABCDEFGM");
    await query(toggleSql(owner, conn, false, null));
    conn.version++;
    await query(toggleSql(owner, conn, true, "resend"));
    conn.version++;
    assert.equal((await runOutbox(worker, id)).suppressed, 1);
    for (const [code, change] of [
      ["ABCDEFGN", "update capability_cohort set version=version+2 where capability='discord'"],
      ["ABCDEFGP", "update capability_rollout set version=version+2 where capability='notification_outbox'"],
      ["ABCDEFGQ", `update "order" set status='cancelled' where code='ABCDEFGQ'`],
      ["ABCDEFGR", `update "user" set suspended_at=now() where id='artist'`],
    ]) {
      const next = await create(code);
      await pg.exec(change);
      assert.equal((await runOutbox(worker, next)).suppressed, 1, code);
      await pg.exec(`update "user" set suspended_at=null`);
    }
    assert.equal(calls.length, 2);
  });
  await t.test("429 uses the longer delay, persists global cooldown and does not burn other jobs' attempts", async () => {
    const id = await create("ABCDEFGS");
    const busy = { ...worker, post: async () => reply(429, { retry_after: 130.2, global: true }, { "retry-after": "7" }) };
    assert.equal((await runOutbox(busy, id)).retry, 1);
    assert.equal((await inspect(id)).uncertain_since, null);
    assert.equal((await runOutbox(worker, id)).sent, 0);
    const second = await create("ABCDEFGT");
    assert.equal((await runOutbox(worker, second)).retry, 1);
    assert.equal((await inspect(second)).attempts, 0);
    assert.equal((await query(sql`select count(*)::int as n from discord_bucket where "until">now()+interval '128 seconds'`))[0].n, 2);
    await expire();
    assert.equal((await runOutbox(worker)).sent, 2);
  });
  await t.test("only unstarted leases recover; lost provider acknowledgements are never posted twice or requeued", async () => {
    const id = await create("ABCDEFGV");
    const [lease] = await query<Lease>(claimDeliverySql("resend", id));
    assert.equal(lease.uncertain, false);
    await expire();
    const before = calls.length;
    const loseAck: typeof query = s => { if (calls.length > before) throw new Error("lost"); return query(s); };
    await assert.rejects(runOutbox({ ...worker, query: loseAck }, id), /interrupted/);
    assert.ok((await inspect(id)).uncertain_since);
    await expire();
    assert.equal((await runOutbox(worker)).dead, 1);
    assert.equal((await query(healthSql("resend")))[0].dead, 1);
    const [row] = await query(deadLettersSql("resend"));
    assert.equal(row.channel, "discord");
    assert.equal(row.retryable, false);
    assert.deepEqual(await query(requeueSql({ userId: "buyer", sessionId: "s-buyer" }, "resend", id, 0)), []);
    assert.equal(calls.length, before + 1);
  });
  await t.test("deleted webhooks remove the secret; an old job never follows a new connection", async () => {
    const old = await create("ABCDEFGW");
    const gone = await create("ABCDEFGX");
    assert.equal((await runOutbox({ ...worker, post: async () => reply(404) }, gone)).suppressed, 1);
    assert.deepEqual(await query(sql`select * from discord_connection`), []);
    const fresh = sealWebhook(real, "artist", "shop", url)!;
    await query(connectSql(owner, "resend", fresh));
    const [test] = await query<Reserved>(reserveTestSql(owner, { id: fresh.id, version: 1 }, "resend", "new"));
    await query(completeSql(test, { outcome: { status: "sent" } }));
    await query(toggleSql(owner, test, true, "resend"));
    assert.equal((await runOutbox(worker, old)).suppressed, 1);
    await pg.exec("update creator_page set suspended_at=now() where id='shop'");
    assert.equal((await query(discordViewSql(owner, "resend")))[0].editable, false);
    const current = { id: fresh.id, version: 3 };
    assert.deepEqual(await query(toggleSql({ ...owner, sessionId: "s-other" }, current, false, null)), []);
    assert.equal((await query(toggleSql(owner, current, false, null))).length, 1);
    assert.deepEqual(await query(toggleSql(owner, { ...current, version: 4 }, true, "resend")), []);
    await pg.exec("update capability_cohort set cohort='revoked'");
    assert.equal((await query(discordViewSql(owner, null)))[0].editable, false);
    assert.equal((await query(disconnectSql(owner, { id: fresh.id, version: 4 }))).length, 1);
  });
});
