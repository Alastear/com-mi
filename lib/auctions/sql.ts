import { sql } from "drizzle-orm";
import { newId } from "@/lib/db/id";
import { HOLD_HOURS } from "@/lib/listings/rules";
import { live, type Viewer } from "@/lib/notifications/outbox/access";
import type { Mode } from "@/lib/notifications/outbox/policy";
import { remainingCapacity } from "@/lib/orders/capacity";
import { available, current, eligible, gates, noHold, rounds, runner, seller, topBid, unresolved } from "./access";
import { clearNotices, notices } from "./notices";
import { EXTEND_MINUTES, MAX_EXTENSION, type BidInput, type Manage } from "./rules";

type Start = Extract<Manage, { action: "open" | "offer" }>;

// After lockCapacitySql. A listing can enter auctions only from an unsold draft,
// or after the current round has ended AND any unpaid order released its slot.
export function startSql(owner: Viewer, shop: string, x: Start, id: string, mode: Mode, beta?: boolean) {
  const invite = x.action === "offer";
  const duration = invite ? HOLD_HOURS : x.hours;
  return sql`with permitted as (
    select l.id,u.id as owner,${invite ? sql`a.terms` : sql`p.tos`} as terms,
      ${invite ? sql`next_bid.id` : sql`null::text`} as offered,
      ${invite ? sql`next_bid.amount_cents` : sql`${x.start * 100}::int`} as price,
      ${invite ? sql`a.step_cents` : sql`${x.step * 100}::int`} as step
    from listing l ${seller} ${gates}
      join listing_version v on v.listing_id=l.id and v.revision=l.revision
      join media m on m.id=v.cover_media_id
      left join auction a on a.listing_id=l.id and a.revision=l.revision
      left join auction_resolution z on z.auction_id=a.id
      ${invite ? sql`${topBid} ${runner} join "user" recipient on recipient.id=next_bid.client_user_id` : sql``}
    where p.id=${shop} and u.id=${owner.userId} and ${live(owner)} and ${eligible(mode, beta, true)}
      and ${available} and ${remainingCapacity(true, undefined, beta, true)}>0
      and l.id=${x.listing} and l.revision=${x.revision} and l.slots=1 and ${noHold}
      and ${invite ? sql`${current} and a.id=${x.previous} and a.offered_bid_id is null and z.outcome='won'
           and recipient.suspended_at is null and recipient.id<>u.id`
        : sql`(l.status='draft' or (${current} and z.auction_id is not null))`}
    for share of u,r,c,dr,dc,m ${invite ? sql`,recipient` : sql``}
  ), advanced as (
    update listing l set revision=l.revision+1,status='auction',updated_at=statement_timestamp()
      from permitted p where l.id=p.id returning l.id,l.revision,p.price
  ), snapshot as (
    insert into listing_version(listing_id,revision,title,description,rights,cover_media_id,currency,price_cents,delivery_days)
      select n.id,n.revision,v.title,v.description,v.rights,v.cover_media_id,v.currency,n.price,v.delivery_days
      from advanced n join listing_version v on v.listing_id=n.id and v.revision=n.revision-1
      returning listing_id,revision
  ), opened as (
    insert into auction(id,listing_id,revision,owner_user_id,terms,step_cents,offered_bid_id,opened_at,original_ends_at,ends_at)
      select ${id},s.listing_id,s.revision,p.owner,p.terms,p.step,p.offered,statement_timestamp(),
        statement_timestamp()+make_interval(hours=>${duration}),statement_timestamp()+make_interval(hours=>${duration})
      from snapshot s join permitted p on p.id=s.listing_id returning id,offered_bid_id
  ) ${invite ? sql`,${notices("auction_offered", mode, sql`select id as auction_id,1 as version from opened`,
    sql`select b.client_user_id as recipient,null::text as code from opened o join bid b on b.id=o.offered_bid_id`)}` : sql``}
  select id from opened`;
}

export function archiveSql(owner: Viewer, shop: string, x: Extract<Manage, { action: "archive" }>) {
  return sql`update listing l set status='archived',updated_at=statement_timestamp()
    from creator_page p join "user" u on u.id=p.user_id,auction a join auction_resolution z on z.auction_id=a.id
    where p.id=${shop} and u.id=${owner.userId} and ${live(owner)} and p.suspended_at is null
      and l.creator_page_id=p.id and l.id=${x.listing} and l.revision=${x.revision} and a.id=${x.previous}
      and a.listing_id=l.id and ${current}
      and not exists(select 1 from listing_reservation h where h.listing_id=l.id and h.released_at is null and h.sold_at is null)
    returning l.id`;
}

export function cancelSql(owner: Viewer, shop: string, x: Extract<Manage, { action: "cancel" }>, mode: Mode | null) {
  return sql`with closed as (
    insert into auction_resolution(auction_id,outcome,closed_at)
    select a.id,'cancelled',statement_timestamp() from ${rounds}
    where p.id=${shop} and u.id=${owner.userId} and ${live(owner)} and p.suspended_at is null
      and l.id=${x.listing} and l.revision=${x.revision} and a.id=${x.previous} and ${current}
      and ${unresolved} and a.version=0 and a.offered_bid_id is null and a.ends_at>statement_timestamp()
    returning auction_id
  ), ${closedNotices(mode)} select auction_id from closed`;
}

export function closedNotices(mode: Mode | null) {
  return sql`cleared as (${clearNotices}),${notices("auction_closed", mode,
    sql`select auction_id,1 as version from closed`, sql`select null::text as recipient,null::text as code where false`)}`;
}

// A retry recovers only the exact same user's intent, not a second bid at a
// different price or a reused UUID on another round.
export function priorBidSql(buyer: Viewer, x: BidInput) {
  return sql`select result from bid where client_user_id=${buyer.userId} and request_id=${x.request}
    and auction_id=${x.id} and amount_cents=${x.amount * 100}
    and version=${x.version}+(result='accepted')::int and ${live(buyer)}`;
}

// After lockRoundSql. The trigger advances version and deadline only for a new,
// accepted INSERT. Audit, outbid notice and price all roll back together.
export function bidSql(buyer: Viewer, x: BidInput, mode: Mode | null, limited = false, beta?: boolean) {
  const amount = x.amount * 100;
  return sql`with decision as (
    select a.id,top.client_user_id as previous,a.ends_at,a.original_ends_at,
      case when ${limited} then 'rate'
        when not coalesce((${eligible(mode, beta, true)} and ${available} and a.owner_user_id=u.id
          and b.id<>u.id and b.suspended_at is null and a.offered_bid_id is null),false) then 'unavailable'
        when a.ends_at<=statement_timestamp() or not ${unresolved} or not (${current}) then 'closed'
        when a.version<>${x.version} then 'changed'
        when top.client_user_id=b.id then 'leading'
        when ${amount}::int<coalesce(top.amount_cents::bigint+a.step_cents,v.price_cents) then 'low'
        else 'accepted' end as result
    from ${rounds} ${gates} join media m on m.id=v.cover_media_id ${topBid}
      join "user" b on b.id=${buyer.userId} join session ss on ss.user_id=b.id and ss.id=${buyer.sessionId}
    where a.id=${x.id} and ss.expires_at>statement_timestamp()
    for share of u,b,r,c,dr,dc,ss
  ), recorded as (
    insert into bid(id,auction_id,client_user_id,request_id,amount_cents,version,result,placed_at,ends_at)
    select ${newId("bid")},id,${buyer.userId},${x.request},${amount},${x.version}::int+(result='accepted')::int,
      result,statement_timestamp(),case when result='accepted' then
        least(original_ends_at+make_interval(mins=>${MAX_EXTENSION}),
          greatest(ends_at,statement_timestamp()+make_interval(mins=>${EXTEND_MINUTES}))) else ends_at end
    from decision on conflict (client_user_id,request_id) do nothing returning auction_id,version,result
  ), cleared as (
    delete from notification where entity_type='auction' and type='auction_outbid' and entity_id=${x.id}
      and user_id=${buyer.userId} and exists(select 1 from recorded where result='accepted')
  ), ${notices("auction_bid", mode, sql`select auction_id,version from recorded where result='accepted'`,
    sql`select previous as recipient,null::text as code from decision`)}
  select result from recorded`;
}
