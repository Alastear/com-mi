import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import { PGlite } from "@electric-sql/pglite";
import { sql, type SQL } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { generateVAPIDKeys, type RequestDetails } from "web-push";
import { newId } from "@/lib/db/id";
import { claimDeliverySql, deadLettersSql, enqueueOrderSql, orderStoreSql, requeueSql, type Lease, type Receipt } from "./outbox/sql";
import { runOutbox } from "./outbox/worker";
import { deviceId } from "./push/device";
import { publicAddress, sendPush } from "./push/provider";
import { completePushSql, dispatchPushSql, purgeExpiredPushSql, pushViewSql, resolvePushSql, subscribeSql, testPushSql, unsubscribeSql } from "./push/sql";
import { openPush, pushConfig, sealPush, type Target } from "./push/target";

const pair = generateVAPIDKeys();
const env = { ...process.env, APP_ENV: "production", VERCEL_ENV: "production", NOTIFICATION_OUTBOX: "resend",
  NEXT_PUBLIC_APP_URL: "https://app.example.invalid", WEB_PUSH_DELIVERY: "vapid", WEB_PUSH_KEY_V1: randomBytes(32).toString("base64"),
  VAPID_PUBLIC_KEY: pair.publicKey, VAPID_PRIVATE_KEY: pair.privateKey, VAPID_SUBJECT: "mailto:ops@example.invalid" };
const production = pushConfig(env)!;
const sandbox = pushConfig({ ...env, APP_ENV: "development", VERCEL_ENV: "preview", NOTIFICATION_OUTBOX: "sandbox",
  WEB_PUSH_DELIVERY: "sandbox", VAPID_PRIVATE_KEY: "" })!;
const owner = { userId: "artist", sessionId: "first" }, second = { ...owner, sessionId: "second" };
const other = { userId: "other", sessionId: "other" };
const newDevice = () => deviceId(randomBytes(32).toString("hex"))!;
const endpoint = "https://fcm.googleapis.com/fcm/send/fake:only-for-unit-tests";
const keys = { p256dh: generateVAPIDKeys().publicKey, auth: randomBytes(16).toString("base64url") };
const browser = { endpoint, keys };

test("PUSH: verified VAPID pair, strict HTTPS allowlist, no private targets or credential substitution", () => {
  assert.equal(production.mode, "web_push");
  assert.equal(sandbox.mode, "sandbox");
  for (const override of [{ APP_ENV: "staging" }, { NOTIFICATION_OUTBOX: "sandbox" }, { WEB_PUSH_DELIVERY: "sandbox" },
    { WEB_PUSH_KEY_V1: "bad" }, { VAPID_PRIVATE_KEY: "bad" }, { VAPID_PUBLIC_KEY: keys.p256dh },
    { BETTER_AUTH_SECRET: env.WEB_PUSH_KEY_V1 }, { CRON_SECRET: env.WEB_PUSH_KEY_V1 },
    { VAPID_SUBJECT: "mailto:invalid" }, { NEXT_PUBLIC_APP_URL: "http://localhost" }, { DISCORD_WEBHOOK_KEY_V1: env.WEB_PUSH_KEY_V1 }]) {
    assert.equal(pushConfig({ ...env, ...override }), null);
  }
  for (const address of ["::", "::1", "10.0.0.1", "127.1.2.3", "169.254.169.254", "192.168.1.1", "100.64.0.1",
    "fc00::1", "fe80::1", "::ffff:127.0.0.1", "64:ff9b::a00:1"]) assert.equal(publicAddress(address), false);
  assert.ok(publicAddress("8.8.8.8") && publicAddress("2606:4700:4700::1111"));
  const prepare = (input: unknown) => sealPush(production, owner, "shop", newDevice(), input);
  for (const invalid of [endpoint.replace("https:", "http:"), endpoint.replace(".com/", ".com.invalid/"),
    endpoint.replace(".com/", ".com:443/"), endpoint.replace("fcm.", "x@fcm."), endpoint + "#x", endpoint + "?x",
    endpoint + "\n", endpoint + "/../abc", endpoint.replace("send/", "send/%2f"), "https://127.0.0.1/a"]) {
    assert.equal(prepare({ endpoint: invalid, keys }), null);
  }
  for (const invalid of [{ ...keys, auth: "a" }, { ...keys, p256dh: "A".repeat(87) }]) {
    assert.equal(prepare({ endpoint, keys: invalid }), null);
  }
  for (const base of ["https://web.push.apple.com/", "https://updates.push.services.mozilla.com/wpush/v2/"]) {
    assert.ok(prepare({ endpoint: base + "valid_simulated_token", keys }));
  }
  const target = prepare(browser)!;
  for (const secret of [keys.auth, keys.p256dh, endpoint]) assert.ok(!JSON.stringify(target).includes(secret));
  assert.deepEqual(openPush(production, target)?.sub, browser);
  for (const change of [{ id: newDevice() }, { session_id: "changed" }, { owner_user_id: "other" }, { mode: "sandbox" },
    { creator_page_id: "other" }, { key_version: 2 }, { endpoint_hash: "edited" }, { encrypted_target: "edited" }]) {
    assert.equal(openPush(production, { ...target, ...change }), null);
  }
});

test("PUSH: encrypted POST, provider outcomes and inert sandbox", async () => {
  const target = sealPush(production, owner, "shop", newDevice(), browser)!;
  const simulated = sealPush(sandbox, owner, "shop", newDevice(), null)!;
  const calls: RequestDetails[] = [];
  const post = async (d: RequestDetails) => { calls.push(d); return { status: 201 }; };
  const receipt = newId("dlv");
  assert.equal((await sendPush(sandbox, simulated, "test", 1, post)).status, "simulated");
  assert.equal((await sendPush(production, simulated, "test", 1, post)).status, "dead");
  assert.equal((await sendPush(production, target, "https://bad.example", 1, post)).status, "dead");
  assert.equal(calls.length, 0);
  assert.equal((await sendPush(production, target, receipt, 1, post)).status, "sent");
  assert.equal(calls[0].endpoint, endpoint);
  assert.match(calls[0].headers.Authorization, /^vapid /);
  assert.equal(calls[0].headers["Content-Encoding"], "aes128gcm");
  assert.ok(calls[0].body && !calls[0].body.includes(receipt) && !calls[0].body.includes(target.id));
  assert.ok(!JSON.stringify(calls).includes(pair.privateKey));
  for (const status of [404, 410]) assert.deepEqual(await sendPush(production, target, receipt, 1, async () => ({ status })),
    { status: "suppressed", code: "disconnected" });
  const limited = await sendPush(production, target, receipt, 1, async () => ({ status: 429, retryAfter: "90" }));
  assert.ok(limited.status === "retry" && limited.delay! >= 90);
  for (const status of [302, 400, 401, 408, 503]) {
    const result = await sendPush(production, target, receipt, 1, async () => ({ status }));
    assert.equal(result.status, "dead");
    if (status >= 500 || status === 408) assert.equal(result.uncertain, true);
  }
  assert.deepEqual(await sendPush(production, target, receipt, 1, async () => { throw new Error(endpoint); }),
    { status: "dead", code: "network", uncertain: true });
});

test("PUSH: per-session opt-in and transactional outbox", async t => {
  const pg = new PGlite();
  t.after(() => pg.close());
  const db = drizzle(pg);
  const query = async <T extends Record<string, unknown>>(s: SQL) => (await db.execute(s)).rows as T[];
  const dir = new URL("../db/migrations/", import.meta.url);
  for (const name of (await readdir(dir)).filter(f => f.endsWith(".sql")).sort()) {
    if (name.startsWith("0035")) assert.equal((await query(orderStoreSql("shop", { push: true })))[0].push, false);
    await pg.exec(await readFile(new URL(name, dir), "utf8"));
  }
  await pg.exec(`insert into "user"(id,name,email,role,locale) values ('artist','A','a@example.invalid','user','en'),
    ('other','O','o@example.invalid','admin','th'),('buyer','B','b@example.invalid','user','th');
    insert into session(id,user_id,token,expires_at) values ('first','artist','t1',now()+interval '1 hour'),
      ('second','artist','t2',now()+interval '1 hour'),('other','other','t3',now()+interval '1 hour');
    insert into creator_page(id,user_id,display_name) values('shop','artist','Shop'),('other','other','Other');
    insert into capability_rollout(capability,status) values('notification_outbox','beta'),('web_push','beta');
    insert into capability_cohort(capability,creator_page_id,cohort)
      select capability,id,'beta' from capability_rollout cross join creator_page`);
  const first = sealPush(production, owner, "shop", newDevice(), browser)!;
  const next = sealPush(production, second, "shop", newDevice(), { ...browser, endpoint: endpoint + "2" })!;
  const save = (v: typeof owner, target: Target) => db.transaction(async tx => {
    const [lock, cleanup, insert] = subscribeSql(v, "resend", target);
    await tx.execute(lock);
    await tx.execute(cleanup);
    return (await tx.execute(insert)).rows.length;
  });
  const order = (code: string) => sql`insert into "order"(id,code,creator_page_id,client_user_id) values(${code},${code},'shop','buyer')`;
  const enqueue = (code: string) => enqueueOrderSql(code, "resend", { discord: true, push: true });
  const create = async (code: string) => {
    await query(order(code));
    const [row] = await query<Receipt>(enqueue(code));
    assert.equal(row.queued, null); // No verified email needed for a push device.
    return row.push!;
  };
  const calls: string[] = [];
  const worker = { mode: "resend" as const, query, push: production, wait: async () => {}, send: async () => assert.fail(),
    pushPost: async (d: RequestDetails) => { calls.push(d.endpoint); return { status: 201 }; } };
  await t.test("both gates, owner and session, endpoint uniqueness, device-only tests and private projections", async () => {
    for (const capability of ["web_push", "notification_outbox"]) {
      await pg.exec(`update capability_rollout set status='paused' where capability='${capability}'`);
      assert.equal(await save(owner, first), 0);
      await pg.exec("update capability_rollout set status='beta'");
    }
    assert.equal(await save(other, first), 0);
    assert.equal(await save(second, first), 0);
    assert.equal(await save(owner, first), 1);
    assert.equal(await save(owner, first), 0);
    assert.equal(await save(other, sealPush(production, other, "other", newDevice(), browser)!), 0);
    assert.equal(await save(second, next), 1);
    const views = await query(pushViewSql(owner, "resend"));
    assert.equal(views.length, 2);
    assert.deepEqual(views.filter(r => r.current).map(r => r.id), [first.id]);
    assert.ok(views.find(r => r.current)?.binding);
    assert.equal(views.find(r => !r.current)?.binding, null);
    assert.ok(!JSON.stringify(views).includes(first.endpoint_hash));
    assert.doesNotMatch(JSON.stringify(views), /endpoint|encrypted|session_id|user_agent|fake:only/);
    assert.equal((await query(pushViewSql(other, "resend")))[0].id, null);
    assert.deepEqual(await query(testPushSql(second, first.id, "resend")), []);
    assert.deepEqual(await query(unsubscribeSql(other, first.id)), []);
    assert.equal((await query(testPushSql(owner, first.id, "resend"))).length, 1);
    assert.equal((await query(resolvePushSql(owner, first.id, "test"))).length, 1);
    assert.deepEqual(await query(resolvePushSql(second, first.id, "test")), []);
  });
  await t.test("one receipt per device, rollback, no replay and receiving session checks", async () => {
    await assert.rejects(db.transaction(async tx => {
      await tx.execute(order("ABCDEFGH"));
      await tx.execute(enqueue("ABCDEFGH"));
      throw new Error("rollback");
    }), /rollback/);
    assert.deepEqual(await query(sql`select * from notification_delivery`), []);
    const ids = await create("ABCDEFGH");
    assert.equal(new Set(ids).size, 2);
    assert.deepEqual((await query<Receipt>(enqueue("ABCDEFGH")))[0].push, []);
    for (const id of ids) {
      assert.deepEqual(await query(resolvePushSql(owner, first.id, id)), []);
      assert.equal((await runOutbox({ ...worker, mode: "sandbox", push: sandbox }, id)).simulated, 0);
      assert.equal((await runOutbox(worker, id)).sent, 1);
      assert.equal((await runOutbox(worker, id)).sent, 0);
      const isFirst = calls.at(-1) === endpoint;
      assert.deepEqual(await query(resolvePushSql(isFirst ? owner : second, isFirst ? first.id : next.id, id)),
        [{ code: "ABCDEFGH", locale: "en" }]);
      assert.deepEqual(await query(resolvePushSql(isFirst ? second : owner, isFirst ? next.id : first.id, id)), []);
    }
    assert.deepEqual(calls.sort(), [endpoint, endpoint + "2"]);
    const old = await create("ABCDEFGJ");
    assert.equal((await query(unsubscribeSql(owner, next.id))).length, 1);
    assert.equal(await save(second, sealPush(production, second, "shop", newDevice(), { ...browser, endpoint: endpoint + "2" })!), 1);
    for (const id of old) await runOutbox(worker, id);
    assert.deepEqual(calls.slice(2), [endpoint]);
    await pg.exec("delete from session where id='second'");
    assert.equal((await query(sql`select id from push_subscription`)).length, 1);
  });
  await t.test("either cohort changing, cancellation, expired session and suspension prevent delivery", async () => {
    const before = calls.length;
    for (const [code, change] of [
      ["ABCDEFGK", "update capability_cohort set version=version+2 where capability='web_push'"],
      ["ABCDEFGM", "update capability_rollout set version=version+2 where capability='notification_outbox'"],
      ["ABCDEFGN", "update \"order\" set status='cancelled' where id='ABCDEFGN'"],
      ["ABCDEFGP", "update session set expires_at=now() where id='first'"],
      ["ABCDEFGQ", "update creator_page set suspended_at=now() where id='shop'"],
    ]) {
      const [id] = await create(code);
      await pg.exec(change);
      assert.equal((await runOutbox(worker, id)).suppressed, 1);
      await pg.exec("update session set expires_at=now()+interval '1 hour'");
    }
    assert.equal(calls.length, before);
    assert.equal((await query(pushViewSql(owner, null)))[0].editable, false);
    assert.deepEqual(await query(testPushSql(owner, first.id, "resend")), []);
    assert.equal((await query(unsubscribeSql(owner, first.id))).length, 1);
    await pg.exec("update creator_page set suspended_at=null");
  });
  await t.test("expired credentials are deleted but a delayed response cannot delete a replacement", async () => {
    const original = sealPush(production, owner, "shop", newDevice(), browser)!;
    assert.equal(await save(owner, original), 1);
    const [id] = await create("ABCDEFGR");
    const [job] = await query<Lease>(claimDeliverySql("resend", id));
    const [target] = await query<Target>(dispatchPushSql("resend", job));
    assert.equal((await query(resolvePushSql(owner, original.id, id))).length, 1);
    await query(unsubscribeSql(owner, original.id));
    assert.deepEqual(await query(resolvePushSql(owner, original.id, id)), []);
    assert.equal(await save(owner, sealPush(production, owner, "shop", newDevice(), browser)!), 1);
    await query(completePushSql(target, { status: "suppressed", code: "disconnected" }, job));
    const fresh = await create("ABCDEFGS");
    assert.equal(fresh.length, 1);
    assert.equal((await runOutbox({ ...worker, pushPost: async () => ({ status: 410 }) }, fresh[0])).suppressed, 1);
    assert.deepEqual(await query(sql`select id from push_subscription`), []);
  });
  await t.test("429 retry, uncertain lease recovery and no manual replay", async () => {
    assert.equal(await save(owner, sealPush(production, owner, "shop", newDevice(), browser)!), 1);
    const [id] = await create("ABCDEFGT");
    const limited = await runOutbox({ ...worker, pushPost: async () => ({ status: 429, retryAfter: "120" }) }, id);
    assert.equal(limited.retry, 1);
    assert.deepEqual(await query(sql`select uncertain_since,next_attempt_at>now()+interval '110 seconds' as waiting
      from notification_delivery where id=${id}`), [{ uncertain_since: null, waiting: true }]);
    await pg.exec(`update notification_delivery set next_attempt_at=now() where id='${id}'`);
    const [job] = await query<Lease>(claimDeliverySql("resend", id));
    await query(dispatchPushSql("resend", job));
    await pg.exec(`update notification_delivery set lease_until=now() where id='${id}'`);
    const before = calls.length;
    assert.equal((await runOutbox(worker, id)).dead, 1);
    assert.equal(calls.length, before);
    const [row] = await query(deadLettersSql("resend"));
    assert.equal(row.channel, "web_push");
    assert.equal(row.retryable, false);
    assert.deepEqual(await query(requeueSql(other, "resend", id, 0)), []);
  });
  await t.test("scheduled cleanup removes only expired subscriptions in the current environment", async () => {
    await query(purgeExpiredPushSql("resend"));
    assert.equal((await query(sql`select id from push_subscription`)).length, 1);
    await pg.exec("update session set expires_at=now() where id='first'");
    await query(purgeExpiredPushSql("sandbox"));
    assert.equal((await query(sql`select id from push_subscription`)).length, 1);
    await query(purgeExpiredPushSql("resend"));
    assert.deepEqual(await query(sql`select id from push_subscription`), []);
  });
});

test("PUSH: worker ignores payload URLs, checks the active session on display and click, never caches pages", async () => {
  const handlers = new Map<string, (event: unknown) => void>();
  const notices: NotificationOptions[] = [], paths: string[] = [];
  let authorized = true;
  const self = {
    addEventListener: (name: string, handler: (event: unknown) => void) => handlers.set(name, handler),
    location: { origin: "https://app.example.invalid" },
    registration: { showNotification: (_: string, options: NotificationOptions) => notices.push(options) },
    clients: { openWindow: (url: string) => paths.push(url) },
  };
  const fetch = (url: string, opts: RequestInit) => {
    assert.equal(url, "/api/notifications/push");
    assert.equal(opts.cache, "no-store");
    assert.equal(opts.redirect, "error");
    return authorized ? Response.json({ body: "New request", code: "ABCDEFGH" }) : new Response(null, { status: 404 });
  };
  runInNewContext(await readFile(new URL("../../public/sw.js", import.meta.url), "utf8"), { self, fetch, URL });
  assert.deepEqual([...handlers.keys()].sort(), ["notificationclick", "push"]);
  async function fire(type: string, data: unknown) {
    let result;
    handlers.get(type)!({ data: { json: () => data }, notification: { data, close() {} }, waitUntil: (p: Promise<void>) => { result = p; } });
    await result;
  }
  const input = { device: newDevice(), receipt: newId("dlv"), body: "private", url: "https://bad.invalid" };
  await fire("push", { ...input, receipt: "../wrong" });
  await fire("push", input);
  assert.equal(notices.length, 1);
  assert.doesNotMatch(JSON.stringify(notices), /private|bad.invalid|ABCDEFGH/);
  await fire("notificationclick", notices[0].data);
  await fire("notificationclick", { ...input, receipt: "test" });
  authorized = false;
  await fire("push", input);
  await fire("notificationclick", notices[0].data);
  assert.equal(notices.length, 1);
  assert.deepEqual(paths, ["/orders/ABCDEFGH", "/settings?tab=notifications", "/"].map(path => self.location.origin + path));
});
