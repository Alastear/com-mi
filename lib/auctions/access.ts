import { sql } from "drizzle-orm";
import { access, image, open } from "@/lib/listings/sql";
import { externalAccess } from "@/lib/notifications/outbox/access";
import type { Mode } from "@/lib/notifications/outbox/policy";

export const installed = sql`to_regclass('public.auction') is not null`;
export const readySql = sql`select ${installed} and to_regclass('public.bid_position') is not null
  and to_regclass('public.auction_resolution') is not null and to_regclass('public.auction_report') is not null
  and to_regclass('public.event_auction_version') is not null
  and (select count(*) from pg_trigger where tgenabled in ('O','A') and (
    (tgrelid=to_regclass('public.bid') and tgname in ('bid_immutable','auction_advance'))
    or (tgrelid=to_regclass('public.auction') and tgname='auction_clock')
    or (tgrelid=to_regclass('public.auction_resolution') and tgname='resolution_immutable')))=4 as ready`;

// Inner joins allow the write statement to lock all three rollout decisions.
// Checking eligibility to start a new sale is separate from settling prior commitments.
export const gates = sql`join capability_rollout r on r.capability='notification_outbox'
  join capability_cohort c on c.capability=r.capability and c.creator_page_id=p.id
  join capability_rollout dr on dr.capability='auctions'
  join capability_cohort dc on dc.capability=dr.capability and dc.creator_page_id=p.id`;
export function eligible(mode: Mode | null, beta?: boolean, lock = false) {
  return sql`(${externalAccess("auctions", mode, beta)} and exists(
    select 1 from capability_rollout g join capability_cohort c on c.capability=g.capability
    where c.creator_page_id=p.id and g.capability='listings' and ${access()} ${lock ? sql`for share of g,c` : sql``}))`;
}
export const seller = sql`join creator_page p on p.id=l.creator_page_id join "user" u on u.id=p.user_id`;
export const rounds = sql`auction a join listing l on l.id=a.listing_id ${seller}
  join listing_version v on v.listing_id=a.listing_id and v.revision=a.revision`;
export const current = sql`l.status='auction' and l.revision=a.revision and a.owner_user_id=u.id and l.slots=1`;
export const unresolved = sql`not exists(select 1 from auction_resolution result where result.auction_id=a.id)`;
export const available = sql`${open} and v.currency=p.currency and ${image}`;
export const topBid = sql`left join bid top on top.auction_id=a.id and top.result='accepted' and top.version=a.version`;
export const noHold = sql`not exists(select 1 from listing_reservation hold where hold.listing_id=l.id and hold.released_at is null)`;
export const runner = sql`left join lateral (
    select loser.id,loser.client_user_id,loser.amount_cents from bid loser
    where loser.auction_id=a.id and loser.result='accepted' and loser.client_user_id<>top.client_user_id
    order by loser.version desc limit 1
  ) next_bid on true`;

// All operations serialize with fixed-price purchases and shop edits. Take this
// lock as its OWN statement: statement_timestamp and the snapshot must be fresh.
export function lockRoundSql(id: string) {
  return sql`select p.id from auction a join listing l on l.id=a.listing_id
    join creator_page p on p.id=l.creator_page_id where a.id=${id} for no key update of p`;
}
