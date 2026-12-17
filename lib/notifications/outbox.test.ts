import assert from "node:assert/strict";
import { test } from "node:test";
import { readFile, readdir } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { sql, type SQL } from "drizzle-orm";
import { claimDeliverySql, deadLettersSql, dispatchSql, enqueueOrderSql, healthSql, orderStoreSql, outboxReadySql, preferenceSql, requeueSql,
  savePreferenceSql, settleSql, type Lease, type Receipt } from "./outbox/sql";
import { failure, outboxMode, type Outcome } from "./outbox/policy";
import { sendRequestMail, type Mail } from "./outbox/provider";
import { runOutbox } from "./outbox/worker";

test("REL: atomic order → bell + mail, private delivery, lease recovery and consent", async t => {
  const pg = new PGlite();
  t.after(() => pg.close());
  const db = drizzle(pg);
  const query = async <T extends Record<string, unknown>>(statement: SQL) => (await db.execute(statement)).rows as T[];
  const dir = new URL("../db/migrations/", import.meta.url);
  for (const name of (await readdir(dir)).filter(f => f.endsWith(".sql")).sort()) {
    if (name.startsWith("0033")) {
      assert.equal((await query(outboxReadySql))[0].ready, false);
      assert.deepEqual((await query(orderStoreSql("shop")))[0], { ready: false, enrolled: false });
    }
    await pg.exec(await readFile(new URL(name, dir), "utf8"));
  }
  assert.equal((await query(outboxReadySql))[0].ready, true);
  await pg.exec(`insert into "user"(id,name,email,email_verified,locale,role) values
    ('artist','Owner','artist@example.org',true,'en','user'),('buyer','Buyer','buyer@example.org',true,'th','user'),
    ('admin','Admin','admin@example.org',true,'th','admin'),('other','Other','other@example.org',true,'en','user');
    insert into session(id,user_id,token,expires_at) select 's-'||id,id,'t-'||id,now()+interval '1 hour' from "user";
    insert into creator_page(id,user_id,display_name) values('shop','artist','A'),('elsewhere','other','O');
    insert into capability_rollout(capability,status) values('notification_outbox','beta');
    insert into capability_cohort(capability,creator_page_id,cohort) values('notification_outbox','shop','beta')`);
  const owner = { userId: "artist", sessionId: "s-artist" }, admin = { userId: "admin", sessionId: "s-admin" };
  const request = (id: string, shop = "shop") => sql`insert into "order"(id,code,creator_page_id,client_user_id)
    values(${id},${id},${shop},'buyer')`;
  const create = async (id: string, mode: "sandbox" | "resend" = "resend") => {
    await query(request(id));
    return (await query<Receipt>(enqueueOrderSql(id, mode)))[0].queued!;
  };
  const mail = async (id: string) => (await query(sql`select * from notification_delivery where id=${id}`))[0];
  const calls: Mail[] = [];
  const worker = { mode: "resend" as const, query, wait: async () => {},
    send: async (input: Mail): Promise<Outcome> => { calls.push(input); return { status: "sent" }; } };
  const expire = (id: string) => query(sql`update notification_delivery set lease_until=now()-interval '1 second' where id=${id}`);

  await t.test("rollback removes all writes, duplicate event cannot add a second unread bell, nonmember keeps legacy sender", async () => {
    await assert.rejects(db.transaction(async tx => {
      await tx.execute(request("ABCDEFGH"));
      await tx.execute(enqueueOrderSql("ABCDEFGH", "resend"));
      throw new Error("abort batch");
    }), /abort batch/);
    for (const table of ["order","notification","domain_event","notification_delivery"]) {
      assert.equal((await query(sql`select * from ${sql.identifier(table)}`)).length, 0);
    }
    await query(request("ABCDEFAA", "elsewhere"));
    assert.deepEqual((await query(enqueueOrderSql("ABCDEFAA", "resend")))[0], { managed: false, queued: null });
    const id = await create("ABCDEFGH");
    assert.deepEqual((await query(enqueueOrderSql("ABCDEFGH", "resend")))[0], { managed: true, queued: null });
    assert.equal((await query(sql`select * from notification_delivery`)).length, 2);
    assert.deepEqual(await query(sql`select user_id,url,data,read_at from notification`),
      [{ user_id: "artist", url: "/orders/ABCDEFGH", data: { code: "ABCDEFGH" }, read_at: null }]);
    const [job] = await query<Lease>(claimDeliverySql("resend"));
    assert.equal(job.id, id);
    assert.equal((await query(claimDeliverySql("resend"))).length, 0);
    await query(dispatchSql("resend", job));
    await expire(id);
    assert.equal((await runOutbox(worker)).sent, 1);
    assert.equal((await query(settleSql(job, failure("network", 1)))).length, 0);
    assert.deepEqual(calls, [{ id, email: "artist@example.org", code: "ABCDEFGH", attempt: 2, locale: "en" }]);
    assert.equal((await mail(id)).status, "sent");
    assert.ok((await mail(id)).accepted_at);
    assert.equal((await runOutbox(worker)).sent, 0);
    assert.equal((await query(sql`select read_at from notification`))[0].read_at, null);
  });
  await t.test("a lost provider acknowledgement uses the same key only inside the dedupe window", async () => {
    const id = await create("ABCDEFBX");
    await assert.rejects(runOutbox({ ...worker, send: async () => { throw new Error("private"); } }), /worker interrupted/);
    assert.ok((await mail(id)).uncertain_since);
    await expire(id);
    await query(sql`update notification_delivery set uncertain_since=now()-interval '24 hours' where id=${id}`);
    assert.equal((await runOutbox(worker)).dead, 1);
    assert.equal((await mail(id)).last_error_code, "window_closed");
    assert.equal((await query(requeueSql(admin, "resend", id, 0))).length, 0);
    assert.equal(calls.length, 1);
  });
  await t.test("recheck ownership, suspension, changed address, cancellation and pilot generation at send time", async () => {
    for (const [id, change, restore] of [
      ["ABCDEFCX", `update "user" set suspended_at=now() where id='artist'`, `update "user" set suspended_at=null`],
      ["ABCDEFDX", `update "user" set email='new@example.org' where id='artist'`, `update "user" set email='artist@example.org' where id='artist'`],
      ["ABCDEFFX", `update "order" set status='cancelled' where code='ABCDEFFX'`, `select 1`],
      ["ABCDEFJX", `update "order" set status='accepted' where code='ABCDEFJX'`, `select 1`],
      ["ABCDEFGX", `update capability_cohort set cohort='revoked',version=2`, `update capability_cohort set cohort='beta',version=3`],
      ["ABCDEFHX", `update creator_page set user_id='admin' where id='shop'`, `update creator_page set user_id='artist' where id='shop'`],
    ]) {
      const queued = await create(id);
      const res = await runOutbox({ ...worker, wait: async () => { await pg.exec(change); } }, queued);
      assert.equal(res.suppressed, 1, id);
      await pg.exec(restore);
    }
    assert.equal(calls.length, 1);
  });
  await t.test("a stale tab or another shop cannot edit preferences; opt-in does not replay old mail", async () => {
    const old = await create("ABCDFFJK");
    const muted = { version: 0, in_app: true, email: false };
    assert.equal((await query(savePreferenceSql({ userId:"other", sessionId:"s-other" }, "resend", muted))).length, 0);
    assert.equal((await query(savePreferenceSql({ ...owner, sessionId:"s-admin" }, "resend", muted))).length, 0);
    assert.equal((await query(savePreferenceSql(owner, "resend", muted)))[0].version, 1);
    assert.equal((await query(savePreferenceSql(owner, "resend", { ...muted, email: true }))).length, 0);
    assert.equal(await create("ABDDEFGH"), null);
    await query(savePreferenceSql(owner, "resend", { version: 1, in_app: false, email: true }));
    assert.equal((await runOutbox(worker, old)).suppressed, 1);
    const next = await create("ABCDEFJK", "sandbox");
    assert.equal((await query(sql`select id from notification where entity_id='ABCDEFJK'`)).length, 0);
    assert.equal((await runOutbox(worker, next)).sent, 0);
    assert.equal((await runOutbox({ ...worker, mode: "sandbox" }, next)).simulated, 1);
    assert.equal((await mail(next)).accepted_at, null);
    await pg.exec(`update capability_rollout set status='paused'`);
    assert.deepEqual(await query(preferenceSql(owner, "resend")), [{ in_app: false, email: true, version: 2, editable: false }]);
    assert.deepEqual(await query(savePreferenceSql(owner, "resend", { ...muted, version: 2 })), []);
    await query(request("ABCDEFKK"));
    assert.deepEqual((await query(enqueueOrderSql("ABCDEFKK", "resend")))[0], { managed: true, queued: null });
    await pg.exec(`update capability_rollout set status='beta'`);
  });
  await t.test("backoff, final crash, role-checked single retry and audit in one statement", async () => {
    const id = await create("ABCDEFMM");
    const busy = { ...worker, send: async (m: Mail) => failure("rate_limited", m.attempt, "120") };
    for (let attempt=1; attempt<=4; attempt++) {
      assert.equal((await runOutbox(busy, id)).retry, 1);
      assert.equal((await runOutbox(busy, id)).retry, 0);
      assert.equal((await mail(id)).attempts, attempt);
      assert.equal((await mail(id)).uncertain_since, null);
      await query(sql`update notification_delivery set next_attempt_at=now() where id=${id}`);
    }
    await query(claimDeliverySql("resend", id));
    await expire(id);
    assert.equal((await runOutbox(worker, id)).dead, 1);
    assert.equal((await query(requeueSql(owner, "resend", id, 0))).length, 0);
    assert.equal((await query(requeueSql(admin, "resend", id, 0))).length, 1);
    assert.equal((await query(requeueSql(admin, "resend", id, 0))).length, 0);
    assert.equal((await runOutbox(worker, id)).sent, 1);
    assert.equal((await query(requeueSql(admin, "resend", id, 1))).length, 0);
    assert.deepEqual(await query(sql`select delivery_id,actor_user_id,requeue from notification_retry_audit`),
      [{ delivery_id: id, actor_user_id: "admin", requeue: 1 }]);
  });
  await t.test("monitor distinguishes stale heartbeats, old jobs and a closed retry window without exposing recipients", async () => {
    const id = await create("ABCDEFNN");
    await query(sql`update notification_delivery set created_at=now()-interval '16 minutes' where id=${id}`);
    await pg.exec(`update notification_worker set succeeded_at=now()-interval '27 hours'`);
    const [before] = await query(healthSql("resend"));
    assert.equal(before.stale, true);
    assert.equal(before.waiting, 1);
    assert.ok(Number(before.oldest_seconds) >= 960);
    const dead = await query(deadLettersSql("resend"));
    assert.equal(dead.length, 1);
    assert.equal(dead[0].retryable, false);
    assert.doesNotMatch(JSON.stringify(dead), /example.org|artist|ABCDEFBX|audience_hash/i);
    await runOutbox(worker);
    const [after] = await query(healthSql("resend"));
    assert.equal(after.stale, false);
    assert.equal(after.oldest_seconds, 0);
    assert.equal(after.dead, 1);
  });
  await t.test("a crash after provider acceptance reuses the original key and settles a single message", async () => {
    const id = await create("ABCDEFPP");
    const accepted = new Map<string, string>();
    const attempts: number[] = [];
    const send = async (mail: Mail): Promise<Outcome> => {
      attempts.push(mail.attempt);
      return sendRequestMail(mail, async (_, init) => {
        const key = new Headers(init?.headers).get("idempotency-key")!;
        const body = String(init?.body);
        if (accepted.has(key)) assert.equal(accepted.get(key), body);
        else accepted.set(key, body);
        return Response.json({ id: "same-provider-id" });
      }, { ...process.env, RESEND_API_KEY: "mock", EMAIL_FROM: "mock@example.invalid" });
    };
    const loseAck: typeof query = statement => {
      if (accepted.size) throw new Error("database unavailable during acknowledgement");
      return query(statement);
    };
    await assert.rejects(runOutbox({ ...worker, send, query: loseAck }, id), /worker interrupted/);
    assert.equal((await mail(id)).status, "sending");
    await expire(id);
    assert.equal((await runOutbox({ ...worker, send }, id)).sent, 1);
    assert.deepEqual([...accepted.keys()], [`order-created/${id}`]);
    assert.deepEqual(attempts, [1, 2]);
    assert.equal((await mail(id)).uncertain_since, null);
  });
  await t.test("neither admin nor a stale tab can bypass a cooldown or revoked session", async () => {
    const id = await create("ABCDEFQQ");
    await query(sql`update notification_delivery set attempts=4 where id=${id}`);
    assert.equal((await runOutbox({ ...worker, send: async m => failure("rate_limited", m.attempt, "600") }, id)).dead, 1);
    assert.equal((await query(requeueSql(admin, "resend", id, 0))).length, 0);
    await query(sql`update notification_delivery set next_attempt_at=now() where id=${id}`);
    await pg.exec(`update session set expires_at=now() where user_id in ('admin','artist')`);
    assert.equal((await query(requeueSql(admin, "resend", id, 0))).length, 0);
    assert.deepEqual(await query(preferenceSql(owner, "resend")), []);
    assert.deepEqual(await query(savePreferenceSql(owner, "resend", { version: 2, email: false, in_app: true })), []);
    assert.deepEqual(await query(sql`select id from notification_retry_audit where delivery_id=${id}`), []);
  });
  await t.test("server off and a partial schema never route a former member to the legacy sender", async () => {
    await pg.exec(`update capability_cohort set cohort='revoked'`);
    await query(request("ABCDEFRR"));
    assert.deepEqual((await query(enqueueOrderSql("ABCDEFRR", null)))[0], { managed: true, queued: null });
    assert.deepEqual(await query(sql`select id from notification where entity_id='ABCDEFRR'`), []);
    await pg.exec(`alter table notification_worker rename to disabled_worker`);
    assert.equal((await query(outboxReadySql))[0].ready, false);
    assert.deepEqual((await query(orderStoreSql("shop")))[0], { ready: true, enrolled: true });
    await pg.exec(`alter table notification_preference rename to disabled_preference`);
    assert.deepEqual((await query(orderStoreSql("shop")))[0], { ready: false, enrolled: true });
  });
});

test("REL: explicit environments, stable Resend key, minimal content and safe failure codes", async () => {
  const env = { ...process.env, APP_ENV: "development", NOTIFICATION_OUTBOX: "resend", VERCEL_ENV: "preview",
    RESEND_API_KEY: "fake-key", EMAIL_FROM: "no-reply@example.invalid" };
  assert.equal(outboxMode(env), null);
  assert.equal(outboxMode({ ...env, NOTIFICATION_OUTBOX: "sandbox" }), "sandbox");
  assert.equal(outboxMode({ ...env, APP_ENV: "production", VERCEL_ENV: "production" }), "resend");
  const input = { id:"dlv_ABC", attempt:1, code:"ABCDEFGH", email:"artist@example.org", locale:"en" };
  const payloads: string[] = [];
  const send = (response: Response, attempt = 1) => sendRequestMail({ ...input, attempt }, async (url, init) => {
    assert.equal(url, "https://api.resend.com/emails");
    assert.equal(new Headers(init?.headers).get("idempotency-key"), "order-created/dlv_ABC");
    payloads.push(String(init?.body));
    return response;
  }, env);
  assert.equal((await send(Response.json({ id: "accepted" }))).status, "sent");
  assert.equal((await send(Response.json({}, { status: 503 }), 2)).status, "retry");
  assert.equal(payloads[0], payloads[1]);
  assert.match(JSON.parse(payloads[0]).text, /\/orders\/ABCDEFGH/);
  assert.doesNotMatch(payloads[0], /fake-key|reference|X-Amz|undefined/);
  const busy = await send(new Response(null, { status: 429, headers: { "retry-after": "120" } }));
  assert.ok(busy.status === "retry" && busy.delay! >= 120);
  for (const [name, status] of [["concurrent_idempotent_requests","retry"], ["invalid_idempotent_request","dead"]]) {
    assert.equal((await send(Response.json({ name }, { status: 409 }))).status, status);
  }
  assert.equal((await send(Response.json({}, { status: 500 }), 5)).status, "dead");
  const timeout = await sendRequestMail(input, async () => { throw new DOMException("secret error", "TimeoutError"); }, env);
  assert.ok(timeout.status === "retry" && timeout.uncertain && timeout.code === "timeout");
  assert.doesNotMatch(JSON.stringify(timeout), /secret error/);
});
