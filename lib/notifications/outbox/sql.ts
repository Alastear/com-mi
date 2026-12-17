import { sql } from "drizzle-orm";
import { newId } from "@/lib/db/id";
import { emailDestination } from "@/lib/waitlist/access";
import type { WaitlistMail } from "@/lib/waitlist/delivery";
import { MAX_ATTEMPTS, MAX_REQUEUES, type Mode, type Outcome } from "./policy";
import { active, live, newOrderWindow, recipients, type Viewer } from "./access";
import { discordMode, discordReceipt, discordStore } from "../discord/access";
import { pushMode, pushReceipts, pushStore } from "../push/access";
export type { Viewer } from "./access";

const orderStore = sql`to_regclass('public.domain_event') is not null
  and to_regclass('public.notification_delivery') is not null and to_regclass('public.notification_preference') is not null`;
export const outboxReadySql = sql`select ${orderStore}
  and to_regclass('public.notification_worker') is not null and to_regclass('public.notification_retry_audit') is not null as ready`;

// An old schema is safe for a never-enrolled shop only. Missing monitoring tables
// must not disable transactional writes or route an opted-out artist to notify().
export type Channels = { discord?: boolean; push?: boolean };
export function orderStoreSql(shopId: string, { discord, push }: Channels = {}) {
  return sql`select ${orderStore} as ready, ${discord ? sql`${discordStore} as discord,
    exists(select 1 from capability_cohort where capability='discord' and creator_page_id=${shopId}) as discord_member,` : sql``}
    ${push ? sql`${pushStore} as push,
      exists(select 1 from capability_cohort where capability='web_push' and creator_page_id=${shopId}) as push_member,` : sql``}
    exists(select 1 from capability_cohort
    where capability='notification_outbox' and creator_page_id=${shopId}) as enrolled`;
}

export type Preferences = { in_app: boolean; email: boolean; version: number };
export type PreferenceView = Preferences & { editable: boolean };

const routing = sql`${recipients}
  left join notification_preference pref on pref.user_id=u.id and pref.kind='order_created'`;
const managed = sql`(c.creator_page_id is not null or pref.user_id is not null)`;
// Re-read the same identity at dispatch. A changed address, consent or pilot generation never inherits old mail.
const audience = sql`encode(sha256(convert_to(jsonb_build_array(u.id,u.email,coalesce(pref.email_version,0),
  p.id,r.version,c.version)::text,'UTF8')),'hex')`;

export function preferenceSql(v: Viewer, mode: Mode | null) {
  return sql`select coalesce(pref.in_app,true) and p.suspended_at is null as in_app,
      coalesce(pref.email,true) as email,coalesce(pref.version,0) as version,coalesce(${active(mode)},false) as editable
    from creator_page p ${routing} where p.user_id=${v.userId} and ${live(v)} and ${managed}`;
}

export function savePreferenceSql(v: Viewer, mode: Mode, value: Preferences) {
  return sql`insert into notification_preference as prev(user_id,kind,in_app,email,email_version)
    select ${v.userId},'order_created',${value.in_app},${value.email},${value.email ? 0 : 1}
    from (${preferenceSql(v, mode)}) current_pref where current_pref.editable and current_pref.version=${value.version}
    on conflict (user_id,kind) do update set in_app=excluded.in_app,email=excluded.email,version=prev.version+1,
      email_version=prev.email_version+(prev.email<>excluded.email)::int
    where prev.version=${value.version} returning in_app,email,version`;
}

export type Receipt = { managed: boolean; queued: string | null; discord?: string | null; push?: string[] };
/** Runs after the order insert. Only the winning event can insert the bell and channel receipts.
 * Previously enrolled shops keep their bell preference during a pause; never bypass an opt-out via notify(). */
export function enqueueOrderSql(orderId: string, mode: Mode | null, { discord, push }: Channels = {}) {
  const event = newId("evt"), bell = newId("ntf"), mail = newId("dlv");
  return sql`with target as (
    select o.id,o.code,o.client_user_id,o.status='accepted' and o.service_id is null as booking,
      p.id as shop,u.id as recipient,case when u.locale='en' then 'en' else 'th' end as locale,
      coalesce(pref.in_app,true) and u.suspended_at is null and p.suspended_at is null as in_app,
      coalesce(pref.email,true) and u.email_verified and ${active(mode)} as email,${audience} as audience
    from "order" o join creator_page p on p.id=o.creator_page_id ${routing}
    where o.id=${orderId} and o.client_user_id<>p.user_id and ${managed}
  ), recorded as (
    insert into domain_event(id,kind,order_id,version)
    select ${event},'order_created',id,1 from target
    on conflict (order_id,kind,version) do nothing returning id
  ), bell as (
    insert into notification(id,user_id,type,data,url,entity_type,entity_id,actor_user_id)
    select ${bell},t.recipient,'order_created',jsonb_build_object('code',t.code)
      || case when t.booking then '{"source":"listing"}'::jsonb else '{}'::jsonb end,
      '/orders/'||t.code,'order',t.id,t.client_user_id
    from target t cross join recorded where t.in_app returning id
  ), deliveries as (
    insert into notification_delivery(id,event_id,recipient_id,channel,mode,status,locale,audience_hash,accepted_at)
    select ${newId("dlv")}::text,e.id,t.recipient,'in_app',${mode ?? "off"}::text,
      case when b.id is null then 'suppressed' else 'sent' end,t.locale,null,
      case when b.id is not null then statement_timestamp() end
    from recorded e cross join target t left join bell b on true
    union all
    select ${mail}::text,e.id,t.recipient,'email',${mode ?? "off"}::text,
      case when t.email then 'pending' else 'suppressed' end,t.locale,t.audience,null
    from recorded e cross join target t
    ${mode && discord ? discordReceipt(mode) : sql``}
    ${mode && push ? pushReceipts(mode) : sql``}
    returning id,status,channel
  ) select exists(select 1 from target) as managed,
    (select id from deliveries where channel='email' and status='pending') as queued
    ${discord ? sql`,(select id from deliveries where channel='discord') as discord` : sql``}
    ${push ? sql`,(select coalesce(json_agg(id),'[]'::json) from deliveries where channel='web_push') as push` : sql``}`;
}

function channels(mode: Mode) {
  return sql`((channel='email' and mode=${mode}) or (channel='discord' and mode=${discordMode(mode)})
    or (channel='web_push' and mode=${pushMode(mode)}))`;
}
export type Lease = { id: string; lease_token: string; attempts: number; uncertain: boolean; channel: "email" | "discord" | "web_push"; kind?: string };
export function claimDeliverySql(mode: Mode, only?: string) {
  // A crashed final attempt goes to review. Claim one row at a time, never lease a whole
  // batch that could expire while the first provider call is still waiting for a response.
  const exhausted = sql`d.attempts >= ${MAX_ATTEMPTS} + d.requeues`;
  return sql`with candidate as (
    select id from notification_delivery
    where ${channels(mode)} ${only ? sql`and id=${only}` : sql``}
      and ((status in ('pending','retry') and next_attempt_at<=statement_timestamp())
        or (status='sending' and lease_until<=statement_timestamp()))
    order by next_attempt_at,id limit 1 for update skip locked
  )
  update notification_delivery d set
    status=case when ${exhausted} then 'dead' else 'sending' end,
    last_error_code=case when ${exhausted} then 'lease_expired' else d.last_error_code end,
    lease_token=case when not (${exhausted}) then ${newId("lease")}::text end,
    lease_until=case when not (${exhausted}) then statement_timestamp()+interval '90 seconds' end,
    attempts=d.attempts+(not (${exhausted}))::int
  from candidate where d.id=candidate.id
  returning d.id,d.channel,d.lease_token,d.attempts,d.uncertain_since is not null as uncertain,
    (select kind from domain_event where id=d.event_id) as kind`;
}

export function holder(job: Lease) {
  return sql`d.id=${job.id} and d.status='sending' and d.lease_token=${job.lease_token} and d.lease_until>statement_timestamp()`;
}

// Resend keeps idempotency keys for 24h. Reserve one hour for network/clock skew.
const safeWindow = sql`(d.uncertain_since is null or d.uncertain_since>statement_timestamp()-interval '23 hours')`;
function eligible(mode: Mode) {
  return sql`select u.email,o.code,o.status='accepted' as listing from domain_event e join "order" o on o.id=e.order_id
    join creator_page p on p.id=o.creator_page_id ${routing}
    where e.id=d.event_id and e.kind='order_created' and e.version=1 and ${newOrderWindow}
      and u.id=d.recipient_id and u.id<>o.client_user_id and u.email_verified and coalesce(pref.email,true)
      and ${active(mode)} and ${audience}=d.audience_hash`;
}

export type Dispatch = { email: string | null; locale: string; safe: boolean } & ({ code: string | null; listing: boolean } | WaitlistMail);
/** Persist possible acceptance BEFORE doing I/O. A crash or failed acknowledgement leaves this fence intact. */
export function dispatchSql(mode: Mode, job: Lease) {
  // Old schemas only have order events and must never reference the waitlist tables.
  const target = job.kind === "waitlist_confirm" || job.kind === "waitlist_invited" ? emailDestination(mode) : eligible(mode);
  return sql`with check_target as (
    select d.id,d.locale,${safeWindow} as safe,t.* from notification_delivery d
    left join lateral (${target}) t on true
    where ${holder(job)} and d.mode=${mode} and d.channel='email'
  ) update notification_delivery d set uncertain_since=case
      when t.safe and t.email is not null then coalesce(d.uncertain_since,statement_timestamp()) else d.uncertain_since end
    from check_target t where d.id=t.id and ${holder(job)}
    returning t.*`;
}

export function settleSql(job: Lease, outcome: Outcome) {
  const failed = outcome.status === "retry" || outcome.status === "dead";
  const keepFence = outcome.status !== "sent" && outcome.status !== "simulated" &&
    (job.uncertain || (failed && outcome.uncertain === true));
  return sql`update notification_delivery d set status=${outcome.status},lease_token=null,lease_until=null,
    last_error_code=${"code" in outcome ? outcome.code : null},
    uncertain_since=case when ${keepFence} then d.uncertain_since end,
    accepted_at=case when ${outcome.status === "sent"} then statement_timestamp() end,
    next_attempt_at=statement_timestamp()+make_interval(secs=>${failed ? outcome.delay ?? 0 : 0})
    where ${holder(job)} returning id`;
}

function retryable(mode: Mode, waitlist: boolean) {
  return sql`d.requeues<${MAX_REQUEUES} and d.next_attempt_at<=statement_timestamp()
    and d.last_error_code not in ('window_closed','payload_conflict')
    and ${safeWindow} and (exists(${eligible(mode)}) ${waitlist ? sql`or exists(${emailDestination(mode)})` : sql``})`;
}

export function requeueSql(v: Viewer, mode: Mode, id: string, generation: number, waitlist = false) {
  return sql`with changed as (
    update notification_delivery d set status='pending',requeues=requeues+1,next_attempt_at=statement_timestamp()
    where d.id=${id} and d.mode=${mode} and d.channel='email' and d.status='dead' and d.requeues=${generation}
      and ${live(v, true)} and ${retryable(mode, waitlist)}
    returning d.id,d.requeues,d.last_error_code
  ) insert into notification_retry_audit(id,delivery_id,actor_user_id,error_code,requeue)
    select ${newId("retry")},id,${v.userId},last_error_code,requeues from changed returning id`;
}

export type Health = {
  waiting: number; sending: number; retries: number; dead: number; oldest_seconds: number;
  started_at: string | null; succeeded_at: string | null; failed_at: string | null; stale: boolean;
};
export function healthSql(mode: Mode) {
  return sql`with summary as (
    select count(*) filter(where status='pending')::int as waiting,
      count(*) filter(where status='sending')::int as sending,
      count(*) filter(where status='retry')::int as retries,
      count(*) filter(where status='dead')::int as dead,
      coalesce(extract(epoch from statement_timestamp()-min(created_at) filter(where status<>'dead'))::int,0) as oldest_seconds
    from notification_delivery where ${channels(mode)} and status in ('pending','sending','retry','dead')
  ) select s.*,w.started_at,w.succeeded_at,w.failed_at,
    (w.succeeded_at is null or w.succeeded_at < statement_timestamp()-interval '26 hours' or
      coalesce(w.failed_at>w.succeeded_at,false)) as stale
    from summary s left join notification_worker w on w.mode=${mode}`;
}

export type DeadLetter = {
  id: string; channel: Lease["channel"]; attempts: number; requeues: number; last_error_code: string;
  uncertain: boolean; retryable: boolean; created_at: string;
};
export const PAGE_SIZE = 20;
export function deadLettersSql(mode: Mode, before?: string, waitlist = false) {
  return sql`select d.id,d.channel,d.attempts,d.requeues,d.last_error_code,d.created_at,
      d.uncertain_since is not null as uncertain,(d.channel='email' and ${retryable(mode, waitlist)}) as retryable
    from notification_delivery d where ${channels(mode)} and d.status='dead'
      ${before ? sql`and d.id<${before}` : sql``}
    order by d.id desc limit ${PAGE_SIZE + 1}`;
}
