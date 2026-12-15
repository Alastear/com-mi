import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { drizzle } from "drizzle-orm/postgres-js";
import { sql } from "drizzle-orm";
import postgres from "postgres";
import { claimMailSql, dispatchSql, enqueueOrderSql, requeueSql, settleSql, type Lease } from "../lib/notifications/outbox/sql";

// Run only against the disposable pg_virtualenv cluster, never DATABASE_URL.
const host = process.env.PGHOST ?? "";
assert.ok(host.startsWith("/") || ["localhost", "127.0.0.1", "::1"].includes(host));
const pg = postgres({ max: 12, connection: { statement_timeout: 15_000 } });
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
  const [first] = await db.execute<Lease>(claimMailSql("sandbox"));
  await db.execute(dispatchSql("sandbox", first));
  await pg`update notification_delivery set lease_until=now()-interval '1 second' where id=${first.id}`;
  const claims = await together(() => db.execute<Lease>(claimMailSql("sandbox")).execute());
  const jobs = claims.flat();
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].uncertain, true);
  assert.equal((await db.execute(settleSql(first, { status: "sent" }))).length, 0);
  await db.execute(settleSql(jobs[0], { status: "dead", code: "configuration" }));
  const retries = await together(() => db.execute(requeueSql({ userId: "a", sessionId: "sa" }, "sandbox", first.id, 0)).execute());
  assert.equal(retries.flat().length, 1);
  assert.equal((await pg`select * from notification_retry_audit`).length, 1);
  console.log("Passed: transaction rollback, concurrent deduplication, expired lease takeover, fenced acknowledgement and audited retry.");
} finally {
  await pg.end();
}
