import { sql } from "drizzle-orm";
import { live, newOrderWindow, type Viewer } from "../outbox/access";
import type { Mode } from "../outbox/policy";
import { holder, settleSql, type Lease } from "../outbox/sql";
import { audience, destination, discordAccess, discordMode, discordRecipients } from "./access";
import type { DiscordResult } from "./provider";
import type { Target } from "./target";

export type Connection = { id: string; version: number };
export type DiscordView = {
  shop: string; id: string | null; version: number; suffix: string | null; editable: boolean;
  enabled: boolean; tested: boolean; last_success: string | null; error: string | null;
};
export type Reserved = Target & Connection & { token: string };
export type Dispatch = Reserved & { locale: string; code: string; blocked: boolean };

function owned(v: Viewer) {
  // A suspended shop cannot send, but its active account can still delete the credential.
  return sql`u.id=${v.userId} and u.suspended_at is null and not p.is_demo and ${live(v)}`;
}

/** Browser projection: no token, ciphertext, bucket, full webhook id or provider response. */
export function discordViewSql(v: Viewer, mode: Mode | null) {
  return sql`select p.id as shop,h.id,coalesce(h.version,0) as version,h.suffix,
      coalesce(${discordAccess(mode)} and (h.id is null or h.mode=${mode && discordMode(mode)}),false) as editable,
      coalesce(h.enabled,false) as enabled,h.verified_at is not null as tested,
      h.last_success_at::text as last_success,h.last_error_code as error
    from creator_page p ${discordRecipients}
    left join discord_connection h on h.creator_page_id=p.id and h.owner_user_id=u.id
    where ${owned(v)} and (h.id is not null or ${discordAccess(mode)})`;
}

export function connectSql(v: Viewer, mode: Mode, target: Target) {
  return sql`insert into discord_connection as old
    (id,creator_page_id,owner_user_id,mode,encrypted_target,key_version,suffix,bucket)
    select ${target.id},p.id,u.id,${target.mode},${target.encrypted_target},${target.key_version},${target.suffix},${target.bucket}
    from creator_page p ${discordRecipients}
    where ${owned(v)} and p.id=${target.creator_page_id} and u.id=${target.owner_user_id}
      and ${target.mode}=${discordMode(mode)} and ${discordAccess(mode)}
    on conflict(creator_page_id) do update set id=excluded.id,owner_user_id=excluded.owner_user_id,
      mode=excluded.mode,encrypted_target=excluded.encrypted_target,key_version=excluded.key_version,
      suffix=excluded.suffix,bucket=excluded.bucket,version=1,enabled=false,verified_at=null,last_success_at=null,last_error_code=null
    where old.owner_user_id<>excluded.owner_user_id returning id`;
}

function current(c: Connection) {
  return sql`h.id=${c.id} and h.version=${c.version} and h.creator_page_id=p.id and h.owner_user_id=u.id`;
}

// Owners may still remove their credential and opt out during an outage, pause or downgrade.
export function disconnectSql(v: Viewer, c: Connection) {
  return sql`delete from discord_connection h using creator_page p join "user" u on u.id=p.user_id
    where ${current(c)} and ${owned(v)} returning h.id`;
}

export function toggleSql(v: Viewer, c: Connection, enable: boolean, mode: Mode | null) {
  return sql`update discord_connection h set enabled=${enable},version=h.version+1
    from creator_page p ${discordRecipients}
    where ${current(c)} and ${owned(v)} and h.enabled<>${enable}
      ${enable ? sql`and ${discordAccess(mode)} and h.mode=${mode && discordMode(mode)} and h.verified_at is not null` : sql``}
    returning h.id`;
}

/** Serialize POSTs for a webhook across tests, jobs, shops and reconnects. A crash releases the slot
 * by expiry. The token prevents an older response from shortening a newer reservation. */
function reserve(mode: Mode, token: string) {
  return sql`slot as (
    insert into discord_bucket as b(bucket,token,"until")
    select bucket,${token},statement_timestamp()+interval '90 seconds' from candidate
    where not exists(select 1 from discord_bucket where bucket=${discordMode(mode)} and "until">statement_timestamp())
    on conflict(bucket) do update set token=excluded.token,"until"=excluded."until"
      where b."until"<=statement_timestamp()
    returning bucket,token
  )`;
}

export function reserveTestSql(v: Viewer, c: Connection, mode: Mode, token: string) {
  return sql`with candidate as (
      select h.id,h.bucket from creator_page p ${discordRecipients}
      join discord_connection h on ${current(c)}
      where ${owned(v)} and ${discordAccess(mode)} and h.mode=${discordMode(mode)} and not h.enabled
      for update of h
    ), ${reserve(mode, token)}
    update discord_connection h set version=h.version+1,verified_at=null
    from candidate x join slot s on s.bucket=x.bucket where h.id=x.id and h.version=${c.version}
    returning h.id,h.version,h.owner_user_id,h.creator_page_id,h.mode,h.encrypted_target,h.key_version,h.suffix,h.bucket,s.token`;
}

export function dispatchDiscordSql(mode: Mode, job: Lease) {
  return sql`with candidate as (
    select h.id,h.version,h.owner_user_id,h.creator_page_id,h.mode,h.encrypted_target,h.key_version,h.suffix,h.bucket,
      o.code,d.locale from notification_delivery d join domain_event e on e.id=d.event_id
      join "order" o on o.id=e.order_id join creator_page p on p.id=o.creator_page_id ${destination(mode)}
    where ${holder(job)} and d.channel='discord' and d.mode=${discordMode(mode)} and d.uncertain_since is null
      and e.kind='order_created' and e.version=1 and ${newOrderWindow} and u.id<>o.client_user_id
      and d.recipient_id=u.id and d.audience_hash=${audience}
    for update of d,h
  ), ${reserve(mode, job.lease_token)}, marked as (
    update notification_delivery d set uncertain_since=statement_timestamp()
    from slot where ${holder(job)} returning slot.token
  ) select x.*,m.token,m.token is null as blocked from candidate x left join marked m on true`;
}

// Waiting for another POST or a provider cooldown does not consume a delivery attempt.
export function deferSql(job: Lease, target: Target) {
  return sql`update notification_delivery d set status='retry',attempts=attempts-1,lease_until=null,lease_token=null,
    next_attempt_at=greatest(statement_timestamp()+interval '5 seconds',
      (select max("until") from discord_bucket where bucket in (${target.bucket},${target.mode})))
    where ${holder(job)} and d.uncertain_since is null returning id`;
}

/** Commit the acknowledgement, provider cooldown and connection status together. A delayed
 * acknowledgement cannot change a new connection or enable an untested destination. */
export function completeSql(c: Reserved, result: DiscordResult, job?: Lease) {
  const { outcome, cooldown = 0 } = result;
  const success = outcome.status === "sent" || outcome.status === "simulated";
  const gone = outcome.status === "suppressed" && outcome.code === "disconnected";
  const until = sql`statement_timestamp()+make_interval(secs=>${cooldown})`;
  // Reserve and complete both lock connection → bucket. Even when disconnected, keep the
  // provider cooldown for other users of the same webhook and for a future reconnect.
  const same = sql`h.id in (select connection_id from released) and h.version=${c.version}`;
  return sql`with settled as (${job ? settleSql(job, outcome) : sql`select 1`}),
    locked as (
      select id from discord_connection where id=${c.id} for update
    ), released as (
      update discord_bucket set "until"=${until},token=''
      from settled left join locked l on true
      where bucket=${c.bucket} and token=${c.token} and "until">statement_timestamp()
      returning l.id as connection_id
    ), global_limit as (
      insert into discord_bucket as b(bucket,token,"until") select ${c.mode},'',${until} from released where ${!!result.global}
      on conflict(bucket) do update set "until"=greatest(b."until",excluded."until")
    ), changed as (
      ${gone ? sql`delete from discord_connection h where ${same} returning h.id` :
        sql`update discord_connection h set
          verified_at=case when ${!job && success} then statement_timestamp() else h.verified_at end,
          last_success_at=case when ${success} then statement_timestamp() else h.last_success_at end,
          last_error_code=${outcome.status === "dead" && outcome.code === "rate_limited" ? "exhausted" :
            "code" in outcome ? outcome.code : null}
        where ${same} returning h.id`}
    ) select 1 from ${job ? sql`settled` : sql`changed`}`;
}
