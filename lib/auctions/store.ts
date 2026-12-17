import "server-only";
import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db";
import { listingsReady } from "@/lib/listings/server";
import { shop as listingShop, access } from "@/lib/listings/sql";
import { active } from "@/lib/notifications/outbox/access";
import { outboxMode } from "@/lib/notifications/outbox/policy";
import { canEnroll } from "@/lib/notifications/outbox/server";
import { activeLimitSql } from "@/lib/orders/capacity";
import { installed, readySql } from "./access";

export async function auctionsReady() {
  const ready = (await getDb().execute<{ ready: boolean }>(readySql)).rows[0]?.ready;
  return !!ready && await listingsReady();
}

export async function canEnrollAuctions(page?: string) {
  if (!await canEnroll() || !await auctionsReady()) return false;
  if (!page) return true;
  return (await getDb().execute(sql`select 1 from ${listingShop}
    where p.id=${page} and ${access()} and exists(select 1 from capability_rollout r
      join capability_cohort c on c.capability=r.capability where r.capability='notification_outbox'
        and c.creator_page_id=p.id and ${active(outboxMode())})`)).rows.length > 0;
}

// During unlimited beta no additional query is required on order creation.
export async function auctionCapacityReady(dashboard = false) {
  if (!dashboard && !activeLimitSql("active_orders")) return false;
  return (await getDb().execute<{ ready: boolean }>(sql`select ${installed}
    and to_regclass('public.auction_resolution') is not null as ready`)).rows[0]?.ready === true;
}
