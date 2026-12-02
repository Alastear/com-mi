import { sql } from "drizzle-orm";
import { MAX_REFERENCES, REFERENCE_QUOTA } from "./rules";

export type Viewer = { userId: string; sessionId: string };
export const storeReadySql = sql`select to_regclass('public.order_reference') is not null
  and to_regprocedure('public.require_reference_count(integer,integer)') is not null
  and exists(select 1 from pg_trigger where tgname = 'reference_terminal_retention' and tgrelid = to_regclass('public."order"')) as ready`;

// The auth cookie is cached. Check the live account and session before revealing private files.
function liveViewer(v: Viewer) {
  return sql`exists(select 1 from session ss join "user" u on u.id = ss.user_id
    where ss.id = ${v.sessionId} and ss.user_id = ${v.userId} and ss.expires_at > statement_timestamp() and u.suspended_at is null)`;
}

/** One write policy for the intake hint, reservation, completion and transactional claim.
 * Both Free and paid shops use the independent REF pilot. BRF enrolment isn't required. */
export function admittingService(serviceId: string, v: Viewer | null, env = process.env.APP_ENV) {
  const internal = env === "development" || env === "staging";
  return sql`exists(select 1 from service s join creator_page p on p.id = s.creator_page_id join "user" owner on owner.id = p.user_id
    join capability_rollout r on r.capability = 'reference_uploads'
    join capability_cohort c on c.capability = r.capability and c.creator_page_id = p.id
    where s.id = ${serviceId} and s.is_active and s.deleted_at is null and p.is_published and not p.is_demo
      and p.status in ('open','waitlist') and p.suspended_at is null and owner.suspended_at is null
      and ((r.status = 'beta' and c.cohort = 'beta') or (${internal} and r.status in ('internal','beta') and c.cohort = 'internal'))
      ${v ? sql`and p.user_id <> ${v.userId} and ${liveViewer(v)}` : sql``})`;
}

const draft = sql`a.order_id is null and a.claimed_at is null and a.retired_at is null and a.expires_at > statement_timestamp()`;
const readable = sql`a.ready_at is not null and a.retired_at is null and (a.expires_at is null or a.expires_at > statement_timestamp())`;

export function draftFilesSql(serviceId: string, v: Viewer) {
  return sql`select a.id, a.filename, a.bytes from order_reference a
    where a.buyer_id = ${v.userId} and a.service_id = ${serviceId} and ${draft} and a.ready_at is not null
      and ${liveViewer(v)} order by a.created_at, a.id`;
}
export function lockBuyerSql(id: string) {
  return sql`select pg_advisory_xact_lock(hashtextextended(${`reference:${id}`}, 0))`;
}
export type Reservation = { id: string; serviceId: string; requestId: string; filename: string; bytes: number; digest: string };
/** Run after lockBuyerSql in the same batch. Include pending writes and uncollected objects in quota. */
export function reserveSql(v: Viewer, f: Reservation) {
  return sql`with prior as (
    select a.id, (${draft} and a.digest = ${f.digest}) as reusable
    from order_reference a where a.buyer_id = ${v.userId} and a.service_id = ${f.serviceId}
      and (a.request_id = ${f.requestId} or (a.digest = ${f.digest} and ${draft}))
    order by (a.request_id = ${f.requestId}) desc, a.created_at limit 1
  ), verdict as (
    select case when not ${admittingService(f.serviceId, v)} then 'unavailable'
      when exists(select 1 from prior where not reusable) then 'changed'
      when exists(select 1 from prior) then null
      when (select count(*) from order_reference a where a.buyer_id = ${v.userId} and a.service_id = ${f.serviceId} and ${draft}) >= ${MAX_REFERENCES} then 'limit'
      when (select coalesce(sum(a.bytes),0) from order_reference a where a.buyer_id = ${v.userId}) + ${f.bytes} > ${REFERENCE_QUOTA} then 'quota'
    end as error
  ), inserted as (
    insert into order_reference(id,buyer_id,service_id,request_id,filename,bytes,digest)
    select ${f.id},${v.userId},${f.serviceId},${f.requestId},${f.filename},${f.bytes},${f.digest}
    where (select error is null from verdict) and not exists(select 1 from prior)
    returning id,filename,bytes,ready_at
  ), reused as (
    update order_reference a set last_write_at = case when a.ready_at is null then statement_timestamp() else a.last_write_at end
    where a.id = (select id from prior) and ${draft} and (select error is null from verdict)
    returning a.id,a.filename,a.bytes,a.ready_at
  ) select coalesce(v.error, case when f.id is null then 'changed' end) as error, f.id,f.filename,f.bytes,(f.ready_at is not null) as ready
    from verdict v left join (select * from inserted union all select * from reused) f on true`;
}
export function finishSql(id: string, serviceId: string, v: Viewer) {
  return sql`update order_reference a set ready_at = coalesce(ready_at,statement_timestamp())
    where a.id = ${id} and a.buyer_id = ${v.userId} and a.service_id = ${serviceId} and ${draft}
      and ${admittingService(serviceId,v)} returning a.id,a.filename,a.bytes`;
}
export function discardSql(id: string, v: Viewer) {
  return sql`update order_reference set retired_at = coalesce(retired_at,statement_timestamp())
    where id = ${id} and buyer_id = ${v.userId} and order_id is null and claimed_at is null and ${liveViewer(v)} returning id`;
}
/** A lost HTTP response does not tell us whether the writer has even reserved the slot.
 * Leave an inert receipt for that particular request so a late PUT cannot resurrect a skipped file.
 * A different request deduplicated to an existing image must not remove the other request's file. */
export function cancelAttemptSql(v: Viewer, serviceId: string, requestId: string, receiptId: string) {
  return sql`insert into order_reference as a(id,buyer_id,service_id,request_id,filename,bytes,digest,retired_at)
    select ${receiptId},${v.userId},${serviceId},${requestId},'reference.webp',1,'',statement_timestamp()
    where ${liveViewer(v)} and (${admittingService(serviceId,v)} or exists(select 1 from order_reference r
      where r.buyer_id = ${v.userId} and r.service_id = ${serviceId} and r.request_id = ${requestId}))
    on conflict (buyer_id,service_id,request_id) do update set retired_at = coalesce(a.retired_at,statement_timestamp())
      where a.claimed_at is null and a.order_id is null`;
}
export function claimReferencesSql(orderId: string, serviceId: string, ids: string[], v: Viewer) {
  return sql`with claimed as (
    update order_reference a set order_id = o.id, position = picked.position::int, claimed_at = statement_timestamp(), expires_at = null
    from "order" o, unnest(array[${sql.join(ids.map(id => sql`${id}`),sql`, `)}]::text[]) with ordinality as picked(id,position)
    where a.id = picked.id and o.id = ${orderId} and o.status = 'requested' and o.service_id = ${serviceId}
      and a.service_id = o.service_id and a.buyer_id = o.client_user_id and o.client_user_id = ${v.userId}
      and a.ready_at is not null and ${draft} and ${admittingService(serviceId,v)} returning a.id
  ) select require_reference_count((select count(*)::int from claimed), ${ids.length}::int)`;
}
export function isReferenceConflict(err: unknown) {
  for (let i = 0; i < 5 && err && typeof err === "object"; i++) {
    const e = err as { code?: string; cause?: unknown };
    if (e.code === "PBR01") return true;
    err = e.cause;
  }
  return false;
}
/** A lost order response can lead to a second click. Only reveal the original order
 * for the exact selection, same buyer AND service, without creating another order or notification. */
export function previouslySentSql(serviceId: string, ids: string[], v: Viewer) {
  return sql`select o.code from order_reference a join "order" o on o.id = a.order_id
    where o.client_user_id = ${v.userId} and a.buyer_id = o.client_user_id and a.service_id = ${serviceId} and ${liveViewer(v)}
      and a.id in (${sql.join(ids.map(id => sql`${id}`),sql`, `)})
    group by o.id having count(*) = ${ids.length} and count(*) = (select count(*) from order_reference r where r.order_id = o.id)`;
}
const orderJoins = sql`left join "order" o on o.id = a.order_id left join creator_page p on p.id = o.creator_page_id`;
function orderParty(v: Viewer) {
  return sql`a.order_id is not null and o.client_user_id = a.buyer_id and ${v.userId} in (o.client_user_id,p.user_id)`;
}
export function orderFilesSql(orderId: string, v: Viewer) {
  return sql`select a.id,a.filename,a.bytes,a.expires_at from order_reference a ${orderJoins}
    where a.order_id = ${orderId} and ${orderParty(v)} and ${liveViewer(v)} and ${readable} order by a.position`;
}
export function downloadFileSql(id: string, v: Viewer) {
  return sql`select a.id,a.filename,a.bytes from order_reference a ${orderJoins}
    where a.id = ${id} and ${liveViewer(v)} and ${readable}
      and ((${orderParty(v)}) or (a.buyer_id = ${v.userId} and a.service_id is not null and ${draft}))`;
}

// Every writer checks the same row's retired_at. A stale scan cannot retire a claimed, live reference.
// A short grace after the last write lease outlives the bounded function/R2 PUT, including retries.
const due = sql`a.last_write_at < statement_timestamp() - interval '2 minutes' and
  (a.retired_at is not null or a.expires_at <= statement_timestamp() or a.buyer_id is null
    or (a.order_id is null and (a.claimed_at is not null or a.service_id is null)))`;
export function sweepSql(dryRun: boolean) {
  const candidates = sql`select a.id from order_reference a where ${due} order by a.expires_at nulls last, a.id limit 500`;
  return dryRun ? candidates : sql`update order_reference a set retired_at = coalesce(a.retired_at, statement_timestamp())
    where a.id in (${candidates}) and ${due} returning a.id`;
}
