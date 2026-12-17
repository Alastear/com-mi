import { sql } from "drizzle-orm";
import { live, newOrderWindow, type Viewer } from "../outbox/access";
import type { Mode, Outcome } from "../outbox/policy";
import { holder, settleSql, type Lease } from "../outbox/sql";
import { audience, destination, pushAccess, pushMode, pushRecipients } from "./access";
import type { Target } from "./target";

export type DeviceView = {
  shop: string; editable: boolean; id: string | null; current: boolean; mode: string | null; binding: string | null;
  platform: string; created: string | null; last_success: string | null; error: string | null;
};

/** The browser can detect silent endpoint rotation using an opt-in-specific tag.
 * No endpoint, session id, ciphertext, stable fingerprint or raw user agent in the UI. */
export function pushViewSql(v: Viewer, mode: Mode | null) {
  return sql`select p.id as shop,coalesce(${pushAccess(mode)},false) as editable,
      h.id,h.mode,coalesce(h.session_id=${v.sessionId},false) as current,
      case when h.session_id=${v.sessionId} and h.mode='web_push'
        then encode(sha256(convert_to(h.id||h.endpoint_hash,'UTF8')),'hex') end as binding,
      h.created_at::text as created,h.last_success_at::text as last_success,h.last_error_code as error,
      case when ps.user_agent like '%Android%' then 'Android'
        when ps.user_agent like '%iPhone%' then 'iPhone' when ps.user_agent like '%iPad%' then 'iPad'
        when ps.user_agent like '%Windows%' then 'Windows' when ps.user_agent like '%Macintosh%' then 'Mac'
        when ps.user_agent like '%Linux%' then 'Linux' else '' end as platform
    from creator_page p ${pushRecipients}
    left join (push_subscription h join session ps on ps.id=h.session_id and ps.user_id=h.owner_user_id
      and ps.expires_at>statement_timestamp()) on h.creator_page_id=p.id and h.owner_user_id=u.id
    where u.id=${v.userId} and ${live(v)} and (h.id is not null or ${pushAccess(mode)})
    order by h.created_at desc`;
}

// The owner row lock serializes slot allocation across different sessions. Run all
// three statements in one Neon HTTP batch, with a fresh snapshot after the lock.
export function subscribeSql(v: Viewer, mode: Mode, target: Target) {
  return [
    sql`select id from "user" where id=${v.userId} and ${live(v)} for update`,
    sql`delete from push_subscription h using session ps where h.owner_user_id=${v.userId}
      and h.session_id=ps.id and ps.expires_at<=statement_timestamp() and ${live(v)}`,
    sql`insert into push_subscription
        (id,creator_page_id,owner_user_id,session_id,slot,mode,encrypted_target,key_version,endpoint_hash)
      select ${target.id},p.id,u.id,${v.sessionId},slots.n,${target.mode},
        ${target.encrypted_target},${target.key_version},${target.endpoint_hash}
      from creator_page p ${pushRecipients} cross join generate_series(1,5) as slots(n)
      where p.id=${target.creator_page_id} and u.id=${v.userId} and u.id=${target.owner_user_id}
        and ${v.sessionId}::text=${target.session_id} and ${target.mode}::text=${pushMode(mode)}
        and ${live(v)} and ${pushAccess(mode)}
        and not exists(select 1 from push_subscription h where h.owner_user_id=u.id and h.slot=slots.n)
      order by slots.n limit 1 on conflict do nothing returning id`,
  ] as const;
}

// Deleting the credential must also work during a pause, shop suspension or configuration outage.
export function unsubscribeSql(v: Viewer, id: string) {
  return sql`delete from push_subscription where id=${id} and owner_user_id=${v.userId} and ${live(v)} returning id`;
}

// Better Auth may leave expired session rows until the next sign-in. Purge the
// associated secrets even for artists who never return. Skip active refreshes.
export function purgeExpiredPushSql(mode: Mode) {
  return sql`delete from push_subscription where id in (
    select h.id from push_subscription h join session ps on ps.id=h.session_id
    where h.mode=${pushMode(mode)} and ps.expires_at<=statement_timestamp()
    limit 500 for update of ps,h skip locked
  )`;
}

export function testPushSql(v: Viewer, id: string, mode: Mode) {
  return sql`select h.* from creator_page p ${destination(mode)}
    where u.id=${v.userId} and h.id=${id} and ps.id=${v.sessionId}`;
}

function delivery(mode: Mode) {
  return sql`from notification_delivery d join domain_event e on e.id=d.event_id
    join "order" o on o.id=e.order_id join creator_page p on p.id=o.creator_page_id ${destination(mode)}
    where d.channel='web_push' and d.mode=${pushMode(mode)} and d.recipient_id=u.id and d.audience_hash=${audience}
      and e.kind='order_created' and e.version=1 and o.client_user_id<>u.id`;
}

export function dispatchPushSql(mode: Mode, job: Lease) {
  return sql`with candidate as (
      select h.* ${delivery(mode)} and ${holder(job)} and d.uncertain_since is null and ${newOrderWindow}
      for update of d,h
    ) update notification_delivery d set uncertain_since=statement_timestamp()
      from candidate h where ${holder(job)} and d.uncertain_since is null returning h.*`;
}

/** Revalidate on the receiving browser, including already in-flight pushes and late clicks.
 * A push can arrive before the provider response, hence the persisted pre-send fence. */
export function resolvePushSql(v: Viewer, id: string, receipt: string) {
  const browser = sql`u.id=${v.userId} and h.id=${id} and ps.id=${v.sessionId}`;
  if (receipt === "test") return sql`select null::text as code,u.locale from creator_page p ${destination("resend")}
    where ${browser}`;
  return sql`select o.code,d.locale ${delivery("resend")} and ${browser} and d.id=${receipt}
    and (d.status='sent' or (d.status in ('sending','dead') and d.uncertain_since is not null))`;
}

export function completePushSql(target: Target, outcome: Outcome, job?: Lease) {
  const gone = outcome.status === "suppressed" && outcome.code === "disconnected";
  const success = outcome.status === "sent" || outcome.status === "simulated";
  const same = sql`id=${target.id} and exists(select 1 from settled)`;
  return sql`with settled as (${job ? settleSql(job, outcome) : sql`select 1`}), changed as (
    ${gone ? sql`delete from push_subscription where ${same} returning id`
      : sql`update push_subscription set last_success_at=case when ${success} then statement_timestamp() else last_success_at end,
        last_error_code=${"code" in outcome ? outcome.code : null} where ${same} returning id`}
    ) select 1 from ${job ? sql`settled` : sql`changed`}`;
}
