import { sql } from "drizzle-orm";
import { newId } from "@/lib/db/id";
import { due, image, payout } from "@/lib/listings/sql";
import { live, type Viewer } from "@/lib/notifications/outbox/access";
import type { Mode } from "@/lib/notifications/outbox/policy";
import { available, current, eligible, gates, rounds, runner, topBid, unresolved } from "./access";
import { endingDue } from "./notices";

type Outcome = "won" | "empty" | "cancelled" | "blocked" | "lapsed";
export type Summary = {
  id: string; title: string; kind: "adopt" | "ych"; currency: string; url: string; price: number;
  version: number; ends: string; remaining: number; extended: boolean;
};
export type Detail = Summary & {
  step: number; opening: number; original: string; terms: string[]; rights: string; description: string;
  days: number; owner: boolean; leading: boolean; outcome: Outcome | null; code: string | null; released: boolean;
  history: { amount: number; at: string; mine: boolean }[];
};
export type SellerRound = Pick<Summary, "id" | "version" | "ends" | "remaining" | "price"> & {
  listing: string; outcome: Outcome | null; step: number; invited: boolean; code: string | null;
  released: boolean; sold: boolean; next_price: number | null; expires: string | null;
};
export type Participation = Pick<Summary, "id" | "title" | "currency" | "price" | "ends" | "remaining"> & {
  handle: string; invited: boolean; leading: boolean; outcome: Outcome | null; code: string | null;
  released: boolean; visible: boolean; offer: { url: string; terms: string[]; rights: string; description: string; days: number } | null;
};

const clock = sql`a.id,to_json(a.ends_at)#>>'{}' as ends,ceil(extract(epoch from (a.ends_at-statement_timestamp()))*1000)::float8 as remaining,
  coalesce(top.amount_cents,v.price_cents) as price`;
const summary = sql`${clock},v.title,l.kind,v.currency,m.url,a.version,a.ends_at>a.original_ends_at as extended`;
const publicRound = (mode: Mode | null) => sql`${eligible(mode)} and ${available} and ${current} and a.offered_bid_id is null`;
const publicFrom = sql`from ${rounds} ${gates} join media m on m.id=v.cover_media_id ${topBid}`;
// Alias r is also used by the rollout gate; isolate the shared payment predicate.
const released = sql`exists(select 1 from listing_reservation r where r.order_id=o.id and (r.released_at is not null or ${due}))`;

// Only the current, open round appears on the shop. No bidder names, IDs or
// rejected amounts leave the ledger. A closed page can still show the outcome.
export function storefrontSql(page: string, mode: Mode | null) {
  return sql`select ${summary} ${publicFrom} where p.id=${page} and ${publicRound(mode)}
    and ${unresolved} and a.ends_at>statement_timestamp() order by a.ends_at,a.id`;
}

export function detailSql(page: string, id: string, mode: Mode | null, viewer: Viewer | null) {
  const me = viewer ? sql`(select ${viewer.userId}::text where ${live(viewer)})` : sql`null::text`;
  return sql`select ${summary},a.step_cents as step,v.price_cents as opening,to_json(a.original_ends_at)#>>'{}' as original,
    a.terms,v.rights,v.description,v.delivery_days as days,coalesce(u.id=${me},false) as owner,
    coalesce(top.client_user_id=${me},false) as leading,z.outcome,o.code,${released} as released,
    (select coalesce(json_agg(json_build_object('amount',h.amount_cents,'at',h.placed_at,
      'mine',coalesce(h.client_user_id=${me},false)) order by h.version desc),'[]')
      from (select * from bid where auction_id=a.id and result='accepted' order by version desc limit 10) h) as history
    ${publicFrom} left join auction_resolution z on z.auction_id=a.id
    left join "order" o on o.id=z.order_id and o.client_user_id=${me}
    where p.id=${page} and a.id=${id} and ${publicRound(mode)}`;
}

export function sellerSql(v: Viewer, shop: string) {
  return sql`select ${clock},a.version,l.id as listing,z.outcome,a.step_cents as step,a.offered_bid_id is not null as invited,
    o.code,slot.released,r.sold_at is not null as sold,
    case when slot.released and recipient.suspended_at is null then next_bid.amount_cents end as next_price,
    case when not slot.released and r.sold_at is null then to_json(r.expires_at)#>>'{}' end as expires
    from ${rounds} ${topBid} ${runner} left join "user" recipient on recipient.id=next_bid.client_user_id
    left join auction_resolution z on z.auction_id=a.id left join "order" o on o.id=z.order_id
    left join listing_reservation r on r.order_id=o.id
    cross join lateral (select coalesce(r.released_at is not null or ${due},false) as released) slot
    where ${current} and p.id=${shop} and u.id=${v.userId} and ${live(v)} and p.suspended_at is null`;
}

// No dependency on active rollout for existing bids or private second chances.
// Only the invitee gets the frozen agreement and can explicitly accept it.
export function participationSql(viewer: Viewer, mode: Mode | null) {
  return sql`select ${clock},v.title,v.currency,u.handle,a.offered_bid_id is not null as invited,
    coalesce(top.client_user_id=${viewer.userId},false) as leading,z.outcome,o.code,${released} as released,
    coalesce(${publicRound(mode)},false) as visible,
    case when a.offered_bid_id is not null and z.outcome is null and a.ends_at>statement_timestamp()
      and p.suspended_at is null and u.suspended_at is null and not p.is_demo and ${current}
      and ${payout} and v.currency=p.currency and ${image} then
      json_build_object('url',m.url,'terms',a.terms,'rights',v.rights,'description',v.description,'days',v.delivery_days) end as offer
    from ${rounds} ${gates} ${topBid} left join media m on m.id=v.cover_media_id
    left join auction_resolution z on z.auction_id=a.id left join "order" o on o.id=z.order_id and o.client_user_id=${viewer.userId}
    where ${live(viewer)} and (exists(select 1 from bid b where b.auction_id=a.id and b.client_user_id=${viewer.userId} and b.result='accepted')
      or exists(select 1 from bid b where b.id=a.offered_bid_id and b.client_user_id=${viewer.userId}))
    order by (z.outcome is null) desc,a.ends_at desc,a.id`;
}

export function reportSql(viewer: Viewer, id: string, reason: string, mode: Mode | null) {
  return sql`insert into auction_report(id,auction_id,user_id,reason)
    select ${newId("arp")},a.id,${viewer.userId},${reason} ${publicFrom}
    where a.id=${id} and ${live(viewer)} and (${publicRound(mode)} or exists(
      select 1 from bid b where b.auction_id=a.id and b.client_user_id=${viewer.userId} and b.result='accepted'))
    on conflict (auction_id,user_id) do nothing returning id`;
}

export function workSql(limit: number, ending: boolean) {
  const candidates = ending ? sql`${rounds} where ${endingDue}`
    : sql`auction a where ${unresolved} and a.ends_at<=statement_timestamp()`;
  return sql`select a.id from ${candidates} order by a.ends_at,a.id limit ${limit}`;
}
