import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { sql, type SQL } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import sharp from "sharp";
import { newId } from "../lib/db/id";
import { deliveryPrefix } from "../lib/delivery/path";
import { fixtureManifest } from "../lib/environment/fixture-manifest";
import { consentSql, scheduleSql } from "../lib/milestones/agreement";
import { Command } from "../lib/milestones/rules";
import { commandSql, issuanceSql } from "../lib/milestones/work";
import { claimReferencesSql, downloadFileSql, finishSql, lockBuyerSql, reserveSql } from "../lib/references/sql";

const f = fixtureManifest("restore-drill");
export const jobs = [f.orders[0], f.orders[5]];
const viewer = (userId: string) => ({ userId, sessionId: `session-${userId}` });
const until = () => new Date(Date.now() + 900_000).toISOString();
const image = (color: number) => sharp({ create: { width: 48, height: 48, channels: 3,
  background: { r: 45, g: color, b: 200 } } }).webp({ lossless: true }).toBuffer();

/** Only called inside the private, disposable local cluster. No credentials,
 * network services, notifications or payment providers are involved. */
export async function seedDrill(pg: postgres.Sql, put: (key: string, bytes: Buffer) => Promise<void>) {
  const db = drizzle(pg);
  for (const u of f.users) {
    await pg`insert into "user"(id,name,email,handle,locale,plan)
      values(${u.id},${u.name},${u.email},${u.handle},${u.locale},${u.handle ? "pro" : "free"})`;
    await pg`insert into session(id,user_id,token,expires_at)
      values(${viewer(u.id).sessionId},${u.id},${randomUUID()},now()+interval '1 hour')`;
  }
  await pg`insert into capability_rollout(capability,status) values ('milestones','beta'),('reference_uploads','beta')`;
  for (const [i, job] of jobs.entries()) {
    const { id, code, serviceId } = job;
    const shop = f.shops[i], artist = viewer(shop.userId), client = viewer(job.clientId);
    await pg`insert into creator_page(id,user_id,display_name,is_published) values(${shop.id},${shop.userId},${shop.name},true)`;
    await pg`insert into service(id,creator_page_id,slug,title,base_price_cents)
      values(${serviceId},${shop.id},'qa-drill',${f.services[i].title},100000)`;
    await pg`insert into capability_cohort(capability,creator_page_id,cohort)
      values ('milestones',${shop.id},'beta'),('reference_uploads',${shop.id},'beta')`;
    const ref = newId("ref"), pixels = await image(10 + i);
    await db.transaction(async tx => {
      await tx.execute(lockBuyerSql(client.userId));
      const [r] = await tx.execute(reserveSql(client, { id: ref, serviceId, requestId: randomUUID(),
        filename: "reference.webp", bytes: pixels.length, digest: createHash("sha256").update(pixels).digest("hex") }));
      assert.equal(r.id, ref);
    });
    await put(`brief-references/${ref}.webp`, pixels);
    await db.execute(finishSql(ref, serviceId, client));
    await db.transaction(async tx => {
      await tx.execute(lockBuyerSql(client.userId));
      await tx.execute(sql`insert into "order"(id,code,creator_page_id,client_user_id,service_id,status,is_public_in_queue)
        values(${id},${code},${shop.id},${client.userId},${serviceId},'requested',false)`);
      await tx.execute(claimReferencesSql(id, serviceId, [ref], client));
    });
    const locked = (query: SQL, money = false) => db.transaction(async tx => {
      await tx.execute(sql`select id from "order" where id=${id} for update`);
      const result = await tx.execute(query);
      if (money) await tx.execute(sql`update "order" set amount_paid_cents=(select coalesce(sum(amount_cents),0)
        from payment_record where order_id=${id} and verified_at is not null and voided_at is null and rejected_at is null),
        deposit_met_at=coalesce(deposit_met_at,statement_timestamp()) where id=${id}`);
      return result;
    });
    const original = newId("mil");
    const stages = [25_000, 75_000].map((amountCents, j) => ({
      label: `Phase ${j+1}`, day: (j+1)*5, scope: "Illustration", criteria: "Approved preview", revisions: 1, amountCents,
    }));
    await pg`update "order" set status='quoted' where id=${id}`;
    await pg`insert into order_quote(id,order_id,created_by_user_id,lines,subtotal_cents,total_cents,deposit_cents)
      values(${original},${id},${artist.userId},${JSON.stringify(stages)}::jsonb,100000,100000,25000)`;
    await db.execute(scheduleSql(original, stages));
    assert.equal((await locked(consentSql(client, id, original))).length, 1);
    const pay = (payment: string, cents: number) => locked(sql`
      insert into payment_record(id,order_id,amount_cents,verified_at,verified_by_user_id)
      values(${payment},${id},${cents},statement_timestamp(),${artist.userId})`, true);
    const deposit = newId("pay");
    await pay(deposit, 25_000);
    const step = async (actor: typeof artist, command: Command, expected = 1) => {
      const result = await locked(commandSql(actor, id, Command.parse(command), "sandbox"));
      assert.equal(result.length, expected, command.action);
    };
    await step(artist, { code, agreement: original, action: "propose", stages: [stages[0], { ...stages[1], amountCents: 85_000 }] });
    assert.equal((await pg`select total_cents from "order" where id=${id}`)[0].total_cents, 100_000);
    const [{ id: agreement }] = await pg`select id from milestone_agreement_version where order_id=${id} and revision=2`;
    await step(client, { code, agreement: original, action: "accept", proposal: agreement });

    for (const position of [1, 2]) {
      const base = { code, agreement, position };
      await step(artist, { ...base, action: "start", version: 0 });
      const preview = newId("med"), file = newId("med"), delivery = newId(position === 1 ? "msd" : "dlv");
      for (const mediaId of [preview, file]) {
        const wip = mediaId === preview, key = deliveryPrefix(code) + randomUUID();
        const body = await image(50 + i*60 + position*10 + Number(wip));
        await put(key, body);
        await pg`insert into media(id,owner_user_id,order_id,kind,access,pathname,url,content_type,bytes,status,is_watermarked)
          values(${mediaId},${artist.userId},${id},${wip ? "wip" : position === 1 ? "milestone" : "final"},
            'private',${key},'','image/webp',${body.length},'linked',${wip})`;
      }
      await pg`insert into delivery(id,order_id,media_ids) values(${delivery},${id},${JSON.stringify([file])}::jsonb)`;
      await step(artist, { ...base, action: "submit", version: 1, preview, delivery, files: [file] });
      await step(client, { ...base, action: "approve", version: 2, preview });
      const release = { ...base, action: "release", version: 3 } as const;
      const issue = () => locked(issuanceSql(client, id, delivery, file, until()));
      if (position === 2) {
        await step(artist, release, 0);
        assert.equal((await issue()).length, 0);
        if (i === 1) continue; // Preserve a locked, approved original through restore.
        await pay(newId("pay"), 85_000);
        const interrupted = new Error("interrupted before commit");
        await assert.rejects(db.transaction(async tx => {
          await tx.execute(sql`select id from "order" where id=${id} for update`);
          assert.equal((await tx.execute(commandSql(artist, id, release, "sandbox"))).length, 1);
          throw interrupted;
        }), err => err === interrupted);
        assert.equal((await issue()).length, 0);
        assert.equal((await pg`select id from delivery where id=${delivery} and released_at is null`).length, 1);
      }
      await step(artist, release);
      assert.equal((await issue()).length, 1);
      if (position === 1 && i === 0) {
        await locked(sql`update payment_record set voided_at=statement_timestamp(),voided_by_user_id=${artist.userId}
          where id=${deposit}`, true);
        assert.equal((await issue()).length, 0);
        await pay(newId("pay"), 25_000);
      }
    }
    if (i === 0) await pg`update "order" set status='completed',completed_at=statement_timestamp() where id=${id}`;
  }
  await pg`update capability_rollout set status='paused'`;
}

export async function checkRestoredAccess(pg: postgres.Sql) {
  const db = drizzle(pg);
  const rollback = new Error("roll back probe issuances");
  await assert.rejects(db.transaction(async tx => {
    for (const [i, job] of jobs.entries()) {
      const [o] = await tx.execute(sql`select * from "order" where id=${job.id} for update`);
      assert.equal(o.status, i ? "in_progress" : "completed");
      assert.equal(o.total_cents, 110_000);
      assert.equal(o.amount_paid_cents, i ? 25_000 : 110_000);
      const [events] = await tx.execute(sql`select count(*)::int as receipts from domain_event e
        join notification_delivery d on d.event_id=e.id where e.order_id=${job.id} and e.kind='milestone'
          and d.channel='in_app' and d.mode='sandbox' and d.status='sent'`);
      assert.equal(events.receipts, i ? 9 : 10);
      const [r] = await tx.execute<{ id: string; retained: boolean }>(sql`select r.id,
        r.expires_at is not distinct from o.completed_at + interval '30 days' as retained
        from order_reference r join "order" o on o.id=r.order_id where o.id=${job.id}`);
      assert.equal(r.retained, true);
      const stages = await tx.execute<{ delivery: string; file: string; position: number }>(sql`
        select delivery_id as delivery, files->>0 as file, position from milestone_balance where order_id=${job.id}`);
      assert.equal(stages.length, 2);
      for (const u of f.users) {
        const party = u.id === job.clientId || u.id === f.shops[i].userId;
        assert.equal((await tx.execute(downloadFileSql(r.id, viewer(u.id)))).length, Number(party));
        for (const s of stages) {
          const result = await tx.execute(issuanceSql(viewer(u.id), job.id, s.delivery, s.file, until()));
          assert.equal(result.length, Number(party && (!i || s.position === 1)));
        }
      }
    }
    throw rollback;
  }), err => err === rollback);
  for (const query of [
    pg`update milestone_agreement_version set total_cents=200`,
    pg`delete from payment_allocation`,
    pg`delete from milestone_delivery`,
    pg`update delivery set media_ids='[]' where released_at is not null`,
  ]) {
    await assert.rejects(query, (e: unknown) => e instanceof postgres.PostgresError && e.code === "P0001");
  }
}
