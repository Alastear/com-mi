import { sql } from "drizzle-orm";
import { BETA_FREE_PRO, effectivePlan, PLANS, type PlanId } from "@/lib/billing/plans";
import { ACTIVE_STATUSES } from "@/lib/types";

/** All public requests, private confirmations and round allocations lock this same
 * row FIRST. READ COMMITTED gives the subsequent statement a post-lock snapshot. */
export function lockCapacitySql(shop: string) {
  return sql`select id from creator_page where id=${shop} for no key update`;
}

const unlimited = 2147483647;
const limit = (plan: PlanId, beta: boolean, key: "active_orders" | "active_listings") => {
  const n = PLANS[effectivePlan(plan, beta)].limits[key];
  return Number.isFinite(n) ? n : unlimited;
};

export function activeLimitSql(key: "active_orders" | "active_listings", beta = BETA_FREE_PRO) {
  const free = limit("free", beta, key), pro = limit("pro", beta, key), studio = limit("studio", beta, key);
  if ([free, pro, studio].every(n => n === unlimited)) return null;
  return sql`(case when u.plan_until<=statement_timestamp() then ${free}::int
    when u.plan='studio' then ${studio}::int when u.plan='pro' then ${pro}::int else ${free}::int end)`;
}

// p = shop, u = artist. Count delivered work through the revision window. A pending
// transfer freezes capacity even if the order reached a terminal state in a race.
const orders = sql`(select count(*) from "order" o where o.creator_page_id=p.id and
  (o.status in (${sql.join([...ACTIVE_STATUSES, "delivered"].map(status => sql`${status}`), sql`,`)})
  or exists(select 1 from payment_record pay where pay.order_id=o.id and pay.verified_at is null
    and pay.rejected_at is null and pay.voided_at is null)))`;

function holds(withHolds: boolean, converting?: string) {
  return withHolds ? sql`(select count(*) from waitlist_opening h
    join waitlist_invitation i on i.opening_id=h.id
    join waitlist_entry w on w.id=i.entry_id
    where h.creator_page_id=p.id and h.closed_at is null and w.ended_at is null
      and i.claimed_at is null and i.released_at is null and i.expires_at>statement_timestamp()
      ${converting ? sql`and i.id<>${converting}` : sql``})` : sql`0`;
}

// The capacity lock serializes opening a round and replacing its hold with an order.
// Keep counting commitments even when the shop pauses or downgrades.
function rounds(enabled: boolean) {
  return enabled ? sql`(select count(*) from auction a join listing l on l.id=a.listing_id
    where l.creator_page_id=p.id and not exists(select 1 from auction_resolution x where x.auction_id=a.id))` : sql`0`;
}

/** Same snapshot for both counts, including on unlimited plans. A claim replaces a hold. */
export function capacityUsageSql(shop: string, owner: string, withHolds: boolean, auctions = false) {
  return sql`select ${orders}::int as orders,(${holds(withHolds)}+${rounds(auctions)})::int as reserved
    from creator_page p where p.id=${shop} and p.user_id=${owner}`;
}

export function remainingCapacity(withHolds: boolean, converting?: string, beta = BETA_FREE_PRO, auctions = false) {
  const max = activeLimitSql("active_orders", beta);
  return max ? sql`(${max} - ${orders} - ${holds(withHolds, converting)} - ${rounds(auctions)})` : sql`${unlimited}::int`;
}

// A NULL client_user_id rolls the entire batch back, distinct from a closed shop.
export function admittedBuyerSql(shop: string, buyer: string, withHolds: boolean, converting?: string, beta = BETA_FREE_PRO, auctions = false) {
  return sql`(select ${buyer}::text from creator_page p join "user" u on u.id=p.user_id
    where p.id=${shop} and ${remainingCapacity(withHolds, converting, beta, auctions)}>0 for share of u)`;
}
