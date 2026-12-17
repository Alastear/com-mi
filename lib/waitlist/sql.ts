import { sql } from "drizzle-orm";
import { newId } from "@/lib/db/id";
import { live, type Viewer } from "@/lib/notifications/outbox/access";
import type { Mode } from "@/lib/notifications/outbox/policy";
import { remainingCapacity } from "@/lib/orders/capacity";
import { accepting, activeEntry, canClaim, confirmationPending, CONSENT_VERSION, generation, held,
  mailbox, openRound, recipients } from "./access";

export type Menu = { shop: string; service: string };
export type Round = Menu & { opening: string };
export type Issued = { queued: string | null };

// Mutations below run after lockCapacitySql(shop) in the same Neon HTTP transaction.
export function joinSql(v: Viewer, menu: Menu, email: boolean, mode: Mode) {
  const id = newId("wle");
  return sql`with joined as (
    insert into waitlist_entry(id,creator_page_id,service_id,client_user_id,mode,consent_version,joined_at,email_hash)
    select ${id},p.id,s.id,b.id,${mode},${CONSENT_VERSION},statement_timestamp(),
      case when ${email} then encode(sha256(convert_to(${id}::text||':'||b.email,'UTF8')),'hex') end
    from creator_page p ${recipients} join service s on s.creator_page_id=p.id
      join "user" b on b.id=${v.userId} and b.id<>u.id
    where p.id=${menu.shop} and s.id=${menu.service} and ${accepting(mode)} and ${live(v)}
      and (not ${email} or b.email_verified)
    for share of s,u,b on conflict do nothing returning *
  ), event as (
    insert into domain_event(id,kind,entry_id,version)
      select ${newId("evt")},'waitlist_confirm',id,1 from joined where email_hash is not null returning *
  ), queued as (
    insert into notification_delivery(id,event_id,recipient_id,channel,mode,status,locale,audience_hash)
      select ${newId("dlv")},e.id,b.id,'email',w.mode,'pending',case when b.locale='en' then 'en' else 'th' end,${generation(mode)}
      from event e join joined w on w.id=e.entry_id join "user" b on b.id=w.client_user_id
      join service s on s.id=w.service_id join creator_page p on p.id=w.creator_page_id ${recipients}
      returning id
  ) select (select id from queued) as queued from joined`;
}

export function confirmEmailSql(v: Viewer, shop: string, id: string, mode: Mode) {
  return sql`update waitlist_entry set email_confirmed_at=statement_timestamp() where id in (
    select w.id from waitlist_entry w join "user" b on b.id=w.client_user_id
    join service s on s.id=w.service_id join creator_page p on p.id=w.creator_page_id ${recipients}
    left join waitlist_invitation i on i.entry_id=w.id
    where w.id=${id} and p.id=${shop} and b.id=${v.userId} and ${live(v)} and ${accepting(mode)}
      and ${activeEntry(mode)} and ${confirmationPending}
  ) returning id`;
}

// Withdrawal and email opt-out must work even during a pause, after unpublishing or a downgrade.
export function withdrawSql(v: Viewer, shop: string, id: string, leave: boolean) {
  return sql`with changed as (
    update waitlist_entry set email_hash=null,ended_at=case when ${leave} then statement_timestamp() end
      where id=${id} and creator_page_id=${shop} and client_user_id=${v.userId} and ended_at is null
        and ${live(v)} returning id
  ), released as (
    update waitlist_invitation set released_at=statement_timestamp() where entry_id in (select id from changed)
      and ${leave} and claimed_at is null and released_at is null returning opening_id
  ) select id,(select opening_id from released) as opening from changed`;
}

export const lastOpening = sql`(select prev.id from waitlist_opening prev where prev.service_id=s.id
  order by prev.opened_at desc,prev.id desc limit 1)`;

// Prevent stale submissions (even after open → close) from starting a second campaign.
export function openSql(v: Viewer, round: Round & { previous: string | null; capacity: number; hours: number }, mode: Mode, auctions = false) {
  return sql`insert into waitlist_opening(id,creator_page_id,service_id,owner_user_id,audience_hash,capacity,ttl_hours,opened_at)
    select ${round.opening},p.id,s.id,u.id,${generation(mode)},${round.capacity},${round.hours},statement_timestamp()
    from creator_page p ${recipients} join service s on s.creator_page_id=p.id
    where p.id=${round.shop} and s.id=${round.service} and u.id=${v.userId} and ${live(v)}
      and ${accepting(mode)} and ${lastOpening} is not distinct from ${round.previous}::text
      and ${remainingCapacity(true, undefined, undefined, auctions)}>=${round.capacity} and exists(
        select 1 from waitlist_entry w join "user" b on b.id=w.client_user_id where ${waiting(mode)})
    for share of s,u on conflict do nothing returning id`;
}

export function closeSql(v: Viewer, round: Round) {
  return sql`update waitlist_opening h set closed_at=statement_timestamp()
    from creator_page p where p.id=h.creator_page_id and p.id=${round.shop} and h.id=${round.opening}
      and h.service_id=${round.service} and p.user_id=${v.userId} and ${live(v)} and h.closed_at is null returning h.id`;
}

export function expireSql(shop: string, opening: string) {
  return sql`update waitlist_invitation i set released_at=statement_timestamp()
    from waitlist_opening h,waitlist_entry w where h.id=i.opening_id and h.id=${opening} and h.creator_page_id=${shop}
    and w.id=i.entry_id and i.claimed_at is null and i.released_at is null
    and (i.expires_at<=statement_timestamp() or w.ended_at is not null)`;
}

export const waiting = (mode: Mode | null) => sql`${activeEntry(mode)}
  and not exists(select 1 from waitlist_invitation used where used.entry_id=w.id)`;
const inBatch = (mode: Mode) => sql`${waiting(mode)} and w.joined_at<=h.opened_at
  and not exists(select 1 from waitlist_invitation prior where prior.opening_id=h.id and prior.client_user_id=b.id)`;

/** Only the people already waiting at opening time are eligible. No arbitrary recipient
 * input, no skipping the line. Both the bell and optional email are REL receipts. */
export function issueSql(shop: string, opening: string, mode: Mode, owner?: Viewer, beta?: boolean, auctions = false) {
  // One independent ULID prefix per insert, one distinct final character per slot (1..20).
  const key = (prefix: string) => sql`${newId(prefix).slice(0, -1)}::text||substr('0123456789ABCDEFGHJK',slot,1)`;
  return sql`with round as (
    select h.*,least(h.capacity,${remainingCapacity(true, undefined, beta, auctions)}) as room
    from waitlist_opening h join service s on s.id=h.service_id join creator_page p on p.id=h.creator_page_id ${recipients}
    where p.id=${shop} and h.id=${opening} and ${openRound(mode)}
      ${owner ? sql`and u.id=${owner.userId} and ${live(owner)}` : sql``}
    for share of h,s,u
  ), free as (
    select n as slot,row_number() over(order by n) as pos
    from round h cross join generate_series(1,h.capacity) n
    where not exists(select 1 from waitlist_invitation i where i.opening_id=h.id and i.slot=n and i.released_at is null)
    order by n limit (select greatest(room,0) from round)
  ), first_in_line as (
    select w.id,b.id as buyer,case when b.locale='en' then 'en' else 'th' end as locale,
      (w.email_confirmed_at is not null and b.email_verified and w.email_hash=${mailbox}) as email,w.joined_at
    from round h join service s on s.id=h.service_id join creator_page p on p.id=h.creator_page_id
      join "user" u on u.id=p.user_id join waitlist_entry w on w.service_id=s.id join "user" b on b.id=w.client_user_id
    where ${inBatch(mode)} order by w.joined_at,w.id limit (select count(*) from free) for share of b,w
  ), selected as (
    select *,row_number() over(order by joined_at,id) as pos from first_in_line
  ), issued as (
    insert into waitlist_invitation(id,opening_id,entry_id,client_user_id,slot,issued_at,expires_at)
    select ${key("win")},h.id,q.id,q.buyer,f.slot,statement_timestamp(),statement_timestamp()+make_interval(hours=>h.ttl_hours)
    from round h cross join free f join selected q using(pos) returning *
  ), events as (
    insert into domain_event(id,kind,entry_id,version)
      select ${key("evt")},'waitlist_invited',entry_id,1 from issued returning *
  ), bells as (
    insert into notification(id,user_id,type,data,url,entity_type,entity_id)
      select ${key("ntf")},client_user_id,'waitlist_invited','{}'::jsonb,'/my/requests#waitlist','waitlist',id
      from issued
  ), notices as (
    select e.id as event,q.buyer,i.slot,q.locale,q.email,h.audience_hash from issued i
      join events e on e.entry_id=i.entry_id join selected q on q.id=i.entry_id cross join round h
  ), receipts as (
    insert into notification_delivery(id,event_id,recipient_id,channel,mode,status,locale,audience_hash,accepted_at)
      select ${key("dlv")},event,buyer,'in_app',${mode}::text,'sent',locale,audience_hash,statement_timestamp() from notices
      union all
      select ${key("dlv")},event,buyer,'email',${mode}::text,'pending',locale,audience_hash,null from notices where email
      returning id,channel
  ) select case when channel='email' then id end as queued from receipts`;
}

// The scheduler can only replace an expired or surrendered hold, never start a round.
export function refillableSql(mode: Mode, auctions = false) {
  return sql`select h.creator_page_id as shop,h.id as opening
    from waitlist_opening h join service s on s.id=h.service_id join creator_page p on p.id=h.creator_page_id ${recipients}
    where h.closed_at is null and ${openRound(mode)} and ${remainingCapacity(true, undefined, undefined, auctions)}>0
      and h.capacity>(select count(*) from waitlist_invitation i join waitlist_entry w on w.id=i.entry_id
        where i.opening_id=h.id and (i.claimed_at is not null or (${held} and w.ended_at is null)))
      and exists(select 1 from waitlist_entry w join "user" b on b.id=w.client_user_id where ${inBatch(mode)})
    order by h.opened_at,h.id limit 5`;
}

// Execute after the order INSERT, before committing its details and notifications. The
// guarded UPDATE and the assertion make a lost, expired or already-used seat roll back.
export function claimSql(order: string, invitation: string, mode: Mode) {
  return sql`with claimed as (
    update waitlist_invitation i set order_id=o.id,claimed_at=statement_timestamp()
    from "order" o join service s on s.id=o.service_id join creator_page p on p.id=o.creator_page_id ${recipients}
      join "user" b on b.id=o.client_user_id join waitlist_entry w on w.client_user_id=b.id
      join waitlist_opening h on h.service_id=s.id
    where o.id=${order} and i.id=${invitation} and ${canClaim(mode)} returning i.entry_id
  ), ended as (
    update waitlist_entry set ended_at=statement_timestamp(),email_hash=null
    where id=(select entry_id from claimed) and ended_at is null returning id
  ) select require_waitlist_claim((select id from ended))`;
}

export function claimedOrderSql(v: Viewer, service: string, id: string) {
  return sql`select o.code from waitlist_invitation i join "order" o on o.id=i.order_id
    where i.id=${id} and o.service_id=${service} and i.client_user_id=${v.userId}
      and o.client_user_id=${v.userId} and ${live(v)}`;
}

export function isLostInvitation(err: unknown) {
  for (let depth=0; depth<6 && err && typeof err==="object"; depth++) {
    const e = err as { code?: string; cause?: unknown };
    if (e.code === "PWT01") return true;
    err = e.cause;
  }
  return false;
}
