import { eq } from "drizzle-orm";
import { LockedFeature } from "@/components/locked-feature";
import { requireCreator } from "@/lib/auth-guard";
import { auctionStudio } from "@/lib/auctions/server";
import { effectivePlan, PLANS } from "@/lib/billing/plans";
import { currentPlan } from "@/lib/capabilities/policy";
import { ownerCapabilityAccess } from "@/lib/capabilities/server";
import { getDb, schema } from "@/lib/db";
import { listingsReady } from "@/lib/listings/server";
import { studioSql, type StudioListing } from "@/lib/listings/sql";
import { payoutChannels } from "@/lib/payments/money";
import { Studio } from "./studio";

export default async function ListingsPage() {
  const { user, session } = await requireCreator();
  const access = await ownerCapabilityAccess(user.id, ["listings"]);
  const locked = <LockedFeature feature="listings" />;
  if (!access || access.scope.isDemo) return locked;
  const editable = access.decisions.get("listings")?.allowed === true;
  if (!editable) {
    const read = await ownerCapabilityAccess(user.id, ["listings"], access.scope.creatorPageId, "read_existing");
    if (!read?.decisions.get("listings")?.allowed) return locked;
  }
  if (!await listingsReady()) return locked;
  const db = getDb();
  const [shop, items, auctions] = await Promise.all([
    db.query.creatorPage.findFirst({ where: eq(schema.creatorPage.userId, user.id),
      columns: { currency: true, isPublished: true, status: true, bankAccountNumber: true, promptpayId: true, trueWalletPhone: true } }),
    db.execute<StudioListing>(studioSql({ userId: user.id, sessionId: session.id }, access.scope.creatorPageId)),
    auctionStudio({ userId: user.id, sessionId: session.id }, access.scope.creatorPageId),
  ]);
  if (!shop || !user.handle || (!editable && !items.rows.length)) return locked;
  const plan = effectivePlan(currentPlan(user.plan ?? "free", user.planUntil ?? null, new Date()));
  return <Studio rows={items.rows} handle={user.handle} currency={shop.currency} editable={editable} auctions={auctions}
    visible={shop.isPublished && shop.status === "open" && payoutChannels(shop.currency, shop).available}
    limit={PLANS[plan].limits.active_listings} />;
}
