import { requireCreator } from "@/lib/auth-guard";
import { getOwnShop } from "@/lib/queries/creator";
import { ensureShop } from "@/lib/shop/ensure";
import { effectivePlan, PLANS, type PlanId } from "@/lib/billing/plans";
import { PortfolioManager } from "./portfolio-manager";

export default async function PortfolioPage() {
  const { user } = await requireCreator();
  await ensureShop(user.id, user.handle);

  const shop = await getOwnShop(user.id);
  const items = (shop?.portfolio ?? []).map((p) => ({
    id: p.id,
    title: p.title,
    linkedServiceId: p.linkedServiceId,
    isFeatured: p.isFeatured,
    embedRef: p.embedRef,
    url: p.media?.url ?? null,
    posterUrl: p.media?.posterUrl ?? null,
    durationSeconds: p.media?.durationSeconds ?? null,
    contentType: p.media?.contentType ?? null,
    width: p.media?.width ?? null,
    height: p.media?.height ?? null,
  }));

  const plan = effectivePlan((user.plan ?? "free") as PlanId);
  const services = (shop?.services ?? []).map(({ id, title, isActive }) => ({ id, title, isActive }));
  return <PortfolioManager items={items} services={services} max={PLANS[plan].limits.portfolio_items} />;
}
