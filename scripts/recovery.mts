import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import type postgres from "postgres";
import { deliveryPrefix } from "../lib/delivery/path";
import { FixturePreflightError } from "../lib/environment/fixture-preflight";
import { readySql } from "../lib/milestones/access";
import { isOrderCode } from "../lib/orders/code";
import { MAX_REFERENCES, ReferenceId } from "../lib/references/rules";
import { storeReadySql } from "../lib/references/sql";
import { MAX_DELIVERY_BYTES } from "../lib/storage/keys";
import { migrationPlan } from "./staging-db.mjs";

export type ReadObject = (key: string) => Promise<AsyncIterable<Uint8Array>>;
type ObjectRow = { key: string; bytes: number; digest: string | null };
const hash = (value: string) => createHash("sha256").update(value).digest("hex");
function requireCheck(ok: unknown, label: string): asserts ok {
  if (!ok) throw new FixturePreflightError([`recovery:${label}`]);
}

/** Both capture and verify use a read-only snapshot. Stop writers, workers and
 * retention until the DB and object snapshots are complete: R2 is not in the
 * Postgres transaction. Never persist raw messages, file keys or session data. */
export async function recoverySnapshot(pg: postgres.Sql, code: string, readObject: ReadObject) {
  requireCheck(isOrderCode(code), "order-code");
  const plan = await migrationPlan(pg);
  requireCheck(!plan.pending, "missing-migrations");
  const { tables, objects } = await drizzle(pg).transaction(async tx => {
    await tx.execute(sql`set local time zone 'UTC'`);
    requireCheck((await tx.execute(readySql))[0]?.ready && (await tx.execute(storeReadySql))[0]?.ready, "schema");
    const [order] = await tx.execute<{ id: string; artist: string; client: string }>(sql`
      select o.id, p.user_id as artist, o.client_user_id as client
      from "order" o join creator_page p on p.id=o.creator_page_id
      join "user" a on a.id=p.user_id join "user" b on b.id=o.client_user_id
      where o.code=${code} and a.id<>b.id and a.email like '%@example.invalid' and b.email like '%@example.invalid'`);
    requireCheck(order, "synthetic-parties");
    const { id, artist, client } = order;
    // Reconcile each receipt, including the immutable allocations of voided
    // transfers. Only active receipts fund a stage or count towards the order.
    const [ledger] = await tx.execute(sql`
      select o.total_cents=a.total_cents and o.deposit_cents=a.deposit_cents and o.currency=a.currency
        and o.total_cents=(select sum(amount) from milestone_balance where order_id=o.id)
        and jsonb_array_length(a.stages)=(select count(*) from milestone_balance where order_id=o.id)
        and o.amount_paid_cents=(select sum(paid) from milestone_balance where order_id=o.id)
        and o.amount_paid_cents=(select sum(amount_cents) from payment_record where order_id=o.id
          and verified_at is not null and rejected_at is null and voided_at is null)
        and not exists(select from payment_record r where r.order_id=o.id and
          case when r.verified_at is not null and r.rejected_at is null then r.amount_cents else 0 end <>
          (select coalesce(sum(x.amount_cents),0) from payment_allocation x where x.payment_id=r.id and x.order_id=o.id))
        and not exists(select from milestone_agreement_version v where v.order_id=o.id and v.decision='accepted'
          and (v.proposed_by<>${artist} or v.decided_by is distinct from ${client} or v.decided_at is null))
        and not exists(select from payment_allocation x join milestone_agreement_version v on v.id=x.agreement_id
          join payment_record r on r.id=x.payment_id where x.order_id=o.id and
          (v.order_id<>o.id or r.order_id<>o.id or v.decision is distinct from 'accepted')) as valid
      from "order" o join milestone_agreement_version a on a.order_id=o.id
      join order_quote q on q.id=a.quote_id and q.order_id=o.id and left(q.id,4)='mil_' and q.accepted_at is not null
      where o.id=${id} and a.decision='accepted' order by a.revision desc limit 1`);
    requireCheck(ledger?.valid, "ledger-or-consent");
    // Both test orders have an approved last stage. Its private files must
    // survive even when the last payment and release have not happened yet.
    const [releases] = await tx.execute(sql`
      select bool_and((b.approved_at is not null and d.media_ids=b.files and jsonb_array_length(b.files)>0
        and left(d.id,4)=case when b.last_stage then 'dlv_' else 'msd_' end
        and (select count(*) from media f where f.order_id=b.order_id and b.files ? f.id
          and f.kind=case when b.last_stage then 'final' else 'milestone' end
          and f.status='linked')=jsonb_array_length(b.files)
        and exists(select from media f where f.order_id=o.id and f.id=b.preview and f.kind='wip'
          and f.is_watermarked and f.status='linked')
        and (not b.last_stage or o.approved_preview_id=b.preview)
        and (o.status='completed')=(o.completed_at is not null)
        and case when b.phase='released' then
          b.amount=b.paid and m.delivery_id=b.delivery_id and m.released_by=${artist} and d.released_at is not null
          and exists(select from milestone_agreement_version v where v.id=m.agreement_id
            and v.order_id=o.id and v.decision='accepted')
          and (not b.last_stage or (o.status in ('delivered','completed') and o.amount_paid_cents=o.total_cents))
        else b.last_stage and b.phase='approved' and b.paid<b.amount and o.status='in_progress'
          and m.delivery_id is null and d.released_at is null end) is true)
        and not exists(select from delivery extra where extra.order_id=${id} and extra.released_at is not null
          and not exists(select from milestone_delivery m where m.delivery_id=extra.id and m.order_id=extra.order_id)) as valid
      from milestone_balance b join "order" o on o.id=b.order_id
      left join milestone_delivery m on m.order_id=b.order_id and m.position=b.position
      left join delivery d on d.id=b.delivery_id and d.order_id=b.order_id where b.order_id=${id}`);
    requireCheck(releases?.valid, "release");
    const [receipts] = await tx.execute(sql`
      select bool_and(i.user_id in (${artist},${client}) and d.media_ids ? i.media_id and d.released_at is not null
        and m.order_id is not distinct from d.order_id and i.valid_until>i.issued_at) as valid
      from delivery_issuance i join delivery d on d.id=i.delivery_id
      left join milestone_delivery m on m.delivery_id=d.id where d.order_id=${id}`);
    requireCheck(receipts?.valid, "issuance");
    const [events] = await tx.execute(sql`
      select bool_and(d.id is not null and d.status='sent' and d.mode='sandbox'
        and d.recipient_id in (${artist},${client})) as valid
      from domain_event e left join notification_delivery d on d.event_id=e.id and d.channel='in_app'
      where e.order_id=${id} and e.kind='milestone'`);
    requireCheck(events?.valid, "sandbox-receipts");

    // Hash complete rows inside PostgreSQL to preserve sub-millisecond evidence
    // and avoid moving brief/payment text into the report or console.
    const tables: Record<string, { count: number; sha256: string }> = {};
    for (const table of ["order", "order_item", "order_quote", "order_answer", "order_brief_snapshot",
      "message", "milestone_agreement_version", "order_milestone", "payment_record", "payment_allocation",
      "milestone_refund", "milestone_delivery", "delivery", "delivery_issuance", "media", "order_reference",
      "domain_event", "notification_delivery", "notification"]) {
      const where = table === "order" ? sql`t.id=${id}`
        : table === "delivery_issuance" ? sql`t.delivery_id in (select id from delivery where order_id=${id})`
        : table === "notification_delivery" ? sql`t.event_id in (select id from domain_event where order_id=${id})`
        : table === "notification" ? sql`t.entity_type='order' and t.entity_id=${id}` : sql`t.order_id=${id}`;
      const rows = await tx.execute<{ digest: string }>(sql`
        select encode(sha256(convert_to(to_jsonb(t)::text,'UTF8')),'hex') as digest
        from ${sql.identifier(table)} t where ${where}`);
      tables[table] = { count: rows.length, sha256: hash(rows.map(row => row.digest).sort().join("")) };
    }
    // Ownership can change without the order ID or any of its children changing.
    tables.parties = { count: 2, sha256: hash(JSON.stringify([artist, client])) };
    const objects: ObjectRow[] = [];
    const media = await tx.execute<{ valid: boolean; pathname: string; bytes: number }>(sql`
      select pathname, bytes, owner_user_id=${artist} and kind in ('wip','milestone','final') and access='private'
        and url='' and poster_pathname is null and poster_url is null as valid
      from media where order_id=${id} and status='linked'`);
    for (const f of media) {
      requireCheck(f.valid && f.pathname.startsWith(deliveryPrefix(code)) &&
        /^[a-zA-Z0-9_-]+$/.test(f.pathname.slice(deliveryPrefix(code).length)), "private-media");
      objects.push({ key: f.pathname, bytes: f.bytes, digest: null });
    }
    const refs = await tx.execute<{ valid: boolean; id: string; bytes: number; digest: string }>(sql`
      select r.id, r.bytes, r.digest, r.buyer_id=${client} and r.service_id=o.service_id
        and r.ready_at is not null and r.claimed_at is not null
        and r.retired_at is null and (r.expires_at is not null)=(o.status='completed') as valid
      from order_reference r join "order" o on o.id=r.order_id where r.order_id=${id}`);
    requireCheck(refs.length > 0 && refs.length <= MAX_REFERENCES, "reference-inventory");
    for (const r of refs) {
      requireCheck(r.valid && ReferenceId.safeParse(r.id).success && /^[\da-f]{64}$/.test(r.digest), "reference");
      objects.push({ key: `brief-references/${r.id}.webp`, bytes: r.bytes, digest: r.digest });
    }
    return { tables, objects };
  }, { isolationLevel: "repeatable read", accessMode: "read only" });

  requireCheck(objects.length && new Set(objects.map(o => o.key)).size === objects.length, "object-inventory");
  const files = [];
  for (const object of objects) {
    const digest = createHash("sha256");
    let bytes = 0;
    requireCheck(object.bytes > 0 && object.bytes <= MAX_DELIVERY_BYTES, "object-size");
    for await (const chunk of await readObject(object.key)) {
      bytes += chunk.byteLength;
      requireCheck(bytes <= object.bytes, "object-size");
      digest.update(chunk);
    }
    const sha256 = digest.digest("hex");
    requireCheck(bytes === object.bytes, "object-size");
    requireCheck(!object.digest || sha256 === object.digest, "reference-integrity");
    files.push({ id: hash(object.key), bytes, sha256 });
  }
  files.sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  return { version: 1, migrations: plan.applied, tables, files };
}

export type Snapshot = Awaited<ReturnType<typeof recoverySnapshot>>;
export function verifySnapshot(expected: unknown, actual: Snapshot) {
  if (expected && typeof expected === "object" && "tables" in expected && "files" in expected) {
    const tables = expected.tables as Snapshot["tables"];
    for (const [table, evidence] of Object.entries(actual.tables)) {
      requireCheck(isDeepStrictEqual(tables?.[table], evidence), `snapshot-mismatch:${table}`);
    }
    requireCheck(isDeepStrictEqual(expected.files, actual.files), "snapshot-mismatch:files");
  }
  requireCheck(isDeepStrictEqual(expected, actual), "snapshot-mismatch");
}
