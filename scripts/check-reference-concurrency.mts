import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { claimReferencesSql, isReferenceConflict, lockBuyerSql, reserveSql, sweepSql } from "../lib/references/sql";

// pg_virtualenv creates and destroys this cluster. Never use the application's DATABASE_URL.
const host = process.env.PGHOST ?? "";
assert.ok(host.startsWith("/") || ["localhost", "127.0.0.1", "::1"].includes(host), "A local PostgreSQL test cluster is required");
const pg = postgres({ max: 14, connection: { statement_timeout: 15_000 } });
const db = drizzle(pg);
type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0];
const buyer = { userId: "buyer", sessionId: "session" };

async function claim(tx: Transaction, order: string, id: string) {
  await tx.execute(sql`insert into "order"(id,code,creator_page_id,client_user_id,service_id)
    values (${order},${order},'shop','buyer','service')`);
  await tx.execute(lockBuyerSql(buyer.userId));
  await tx.execute(claimReferencesSql(order, "service", [id], buyer));
}

/** Release the first transaction only once PostgreSQL itself sees the second waiting on it. */
async function contend<T>(first: (tx: Transaction) => Promise<void>, second: () => Promise<T>) {
  const { pending } = await db.transaction(async tx => {
    await first(tx);
    const pending = Promise.allSettled([second()]);
    await tx.execute(sql`do $$ begin
      while not exists(select 1 from pg_locks where not granted and pg_backend_pid() = any(pg_blocking_pids(pid))) loop
        perform pg_sleep(0.01);
      end loop;
    end $$`);
    return { pending };
  });
  return (await pending)[0];
}

try {
  const [cluster] = await pg`select current_setting('cluster_name') as name, to_regclass('public."user"') as users`;
  assert.equal(cluster.name, "ref-regression", "Use pg_virtualenv -t -o cluster_name=ref-regression");
  assert.equal(cluster.users, null, "The reference test needs an empty cluster");
  const dir = new URL("../lib/db/migrations/", import.meta.url);
  for (const name of (await readdir(dir)).filter(name => name.endsWith(".sql")).sort()) {
    await pg.unsafe(await readFile(new URL(name, dir), "utf8")).simple();
  }
  await pg`insert into "user"(id,name,email) values('buyer','Buyer','b@example.invalid'),('artist','Artist','a@example.invalid')`;
  await pg`insert into session(id,user_id,token,expires_at) values('session','buyer','test',now()+interval '1 hour')`;
  await pg`insert into creator_page(id,user_id,display_name,is_published,status) values('shop','artist','Shop',true,'open')`;
  await pg`insert into service(id,creator_page_id,title,slug) values('service','shop','Service','service')`;
  await pg`insert into capability_rollout(capability,status) values('reference_uploads','beta')`;
  await pg`insert into capability_cohort(capability,creator_page_id,cohort) values('reference_uploads','shop','beta')`;

  const reservations = await Promise.all(Array.from({ length: 12 }, (_, i) => db.transaction(async tx => {
    const id = `ref-${i}`;
    await tx.execute(lockBuyerSql(buyer.userId));
    const [row] = await tx.execute(reserveSql(buyer, { id, serviceId: "service", filename: "image.webp", requestId: id, bytes: 100, digest: id }));
    return row.error;
  })));
  assert.equal(reservations.filter(error => error === "limit").length, 7);
  assert.equal(reservations.filter(error => error === null).length, 5);
  const drafts = await pg`update order_reference set ready_at=now(), last_write_at=now()-interval '3 minutes' returning id`;
  assert.equal(drafts.length, 5);
  const [duplicate, claimFirst, cleanFirst] = drafts;

  const duplicateResult = await contend(tx => claim(tx, "original", duplicate.id),
    () => db.transaction(tx => claim(tx, "duplicate", duplicate.id)));
  assert.ok(duplicateResult.status === "rejected" && isReferenceConflict(duplicateResult.reason));

  // Model the deadline passing mid-claim without racing a wall clock: the other connection
  // sees a due draft until the holder commits. Cleanup must recheck the row it waited for.
  await pg`update order_reference set expires_at=now() where id=${claimFirst.id}`;
  const cleanupResult = await contend(async tx => {
    await tx.execute(sql`update order_reference set expires_at=now()+interval '1 hour' where id=${claimFirst.id}`);
    await claim(tx, "winner", claimFirst.id);
  }, () => db.execute(sweepSql(false)).execute());
  assert.ok(cleanupResult.status === "fulfilled" && cleanupResult.value.length === 0);
  const [kept] = await pg`select order_id, retired_at from order_reference where id=${claimFirst.id}`;
  assert.equal(kept.order_id, "winner");
  assert.equal(kept.retired_at, null);

  // Reverse the snapshots: the claimant sees a live draft until the cleaner commits.
  const staleResult = await contend(async tx => {
    await tx.execute(sql`update order_reference set expires_at=now() where id=${cleanFirst.id}`);
    const retired = await tx.execute(sweepSql(false));
    assert.deepEqual(retired.map(row => row.id), [cleanFirst.id]);
  }, () => db.transaction(tx => claim(tx, "stale", cleanFirst.id)));
  assert.ok(staleResult.status === "rejected" && isReferenceConflict(staleResult.reason));
  const orders = await pg`select id from "order" order by id`;
  assert.deepEqual(orders.map(row => row.id), ["original", "winner"]);
  console.log("Passed: parallel file limit, competing submissions, and both claim/cleanup lock orders.");
} finally {
  await pg.end();
}
