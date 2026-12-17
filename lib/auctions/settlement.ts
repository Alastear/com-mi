import { sql } from "drizzle-orm";
import { HOLD_HOURS } from "@/lib/listings/rules";
import { payout } from "@/lib/listings/sql";
import { live, type Viewer } from "@/lib/notifications/outbox/access";
import type { Mode } from "@/lib/notifications/outbox/policy";
import { current, noHold, rounds, unresolved } from "./access";
import { clearNotices, notices } from "./notices";
import { closedNotices } from "./sql";

// Closing is not a new bid. Existing commitments survive a rollout pause,
// downgrade or closing the commission queue. Never create a payable order for
// a suspended party, reassigned shop or unavailable payout currency.
const winner = sql`join bid w on w.result='accepted' and
  ((a.offered_bid_id is null and w.auction_id=a.id and w.version=a.version) or w.id=a.offered_bid_id)
  join "user" b on b.id=w.client_user_id`;
const valid = sql`${current} and ${noHold} and b.id<>u.id and b.suspended_at is null
  and not p.is_demo and p.suspended_at is null and u.suspended_at is null and p.currency=v.currency and ${payout}`;
const due = sql`a.ends_at<=statement_timestamp()`;

export type Award = {
  id: string; version: number; listing: string; revision: number; page: string; owner: string;
  bid: string; buyer: string; price: number; delivery_days: number; currency: string; title: string;
  terms: string[]; rights: string; invited: boolean;
};

function canAward(viewer?: Viewer) {
  return viewer ? sql`a.offered_bid_id=w.id and a.ends_at>statement_timestamp()
    and b.id=${viewer.userId} and exists(select 1 from session ss where ss.id=${viewer.sessionId}
      and ss.user_id=b.id and ss.expires_at>statement_timestamp() for share)`
    : sql`a.offered_bid_id is null and ${due}`;
}

// Read the prospective award for insertNewOrder. The actual order INSERT
// repeats the selection after locking, including the winning bid identity.
export function awardSql(id: string, viewer?: Viewer) {
  return sql`select a.id,a.version,l.id as listing,a.revision,p.id as page,u.id as owner,
    w.id as bid,b.id as buyer,w.amount_cents as price,v.delivery_days,v.currency,v.title,a.terms,v.rights,
    a.offered_bid_id is not null as invited
    from ${rounds} ${winner} where a.id=${id} and ${unresolved} and ${valid} and ${canAward(viewer)}`;
}

export function admittedAwardSql(x: Award, viewer?: Viewer) {
  return sql`(select p.id from ${rounds} ${winner} where a.id=${x.id} and ${unresolved} and ${valid}
    and ${canAward(viewer)} and a.version=${x.version} and a.revision=${x.revision} and l.id=${x.listing}
    and p.id=${x.page} and u.id=${x.owner} and w.id=${x.bid} and b.id=${x.buyer} and w.amount_cents=${x.price}
    for share of u,b)`;
}

export function awardConsentSql(x: Award) {
  return x.invited ? sql`statement_timestamp()` : sql`(select placed_at from bid where id=${x.bid})`;
}

// Only called inside the order batch. The reservation PK, live-slot index
// and one resolution per round make a losing transaction roll back in full.
export function reserveAwardSql(order: string, x: Award, mode: Mode | null) {
  return sql`with held as (
    insert into listing_reservation(order_id,listing_id,revision,client_user_id,request_id,slot,reserved_at,expires_at)
    select o.id,${x.listing},${x.revision},${x.buyer},${`award:${x.id}`},1,o.created_at,
      ${x.invited ? sql`(select ends_at from auction where id=${x.id})` : sql`o.created_at+make_interval(hours=>${HOLD_HOURS})`}
    from "order" o where o.id=${order}
    returning order_id
  ), closed as (
    insert into auction_resolution(auction_id,outcome,bid_id,order_id,closed_at)
    select ${x.id},'won',${x.bid},order_id,statement_timestamp() from held returning auction_id,order_id
  ), cleared as (${clearNotices}), ${notices("auction_closed", mode,
    sql`select auction_id,1 as version from closed`,
    sql`select o.client_user_id as recipient,o.code from closed z join "order" o on o.id=z.order_id`)}
  select order_id from closed`;
}

// If the original candidate became eligible while we waited, leave it for
// another award pass rather than recording a spurious failure.
export function closeWithoutAwardSql(id: string, mode: Mode | null) {
  return sql`with closed as (
    insert into auction_resolution(auction_id,outcome,closed_at)
    select a.id,case when a.offered_bid_id is not null then 'lapsed'
      when a.version=0 then 'empty' else 'blocked' end,statement_timestamp()
    from ${rounds} where a.id=${id} and ${unresolved} and ${due}
      and not exists(select 1 from ${rounds} ${winner} where a.id=${id} and ${valid} and ${canAward()})
    returning auction_id
  ), ${closedNotices(mode)} select auction_id from closed`;
}

export function existingAwardSql(id: string, viewer: Viewer) {
  return sql`select o.code from auction_resolution z join "order" o on o.id=z.order_id
    where z.auction_id=${id} and o.client_user_id=${viewer.userId} and ${live(viewer)}`;
}
