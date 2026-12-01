import { sql } from "drizzle-orm";
import { BETA_FREE_PRO, can, effectivePlan } from "@/lib/billing/plans";
import { evaluateCapability } from "@/lib/capabilities/policy";
import { resolveShopCapability, type ShopCapabilityContext } from "@/lib/capabilities/rollout-policy";

type CreditShop = ShopCapabilityContext & { isDemo: boolean; creatorPageId: string };

export function canHideShopCredit(shop: CreditShop, environment: string | undefined, betaFreePro = BETA_FREE_PRO) {
  const { definition, context } = resolveShopCapability("hide_badge", shop, environment);
  return !shop.isDemo && evaluateCapability(definition, context, "write", { betaFreePro }).allowed;
}

/** Recheck the grant, billing expiry and suspensions at write time, even if a tab already had access. */
export function shopCreditWrite(shop: CreditShop, hidden: boolean, environment: string | undefined, betaFreePro = BETA_FREE_PRO) {
  if (!canHideShopCredit(shop, environment, betaFreePro)) return null;
  const grant = shop.rollouts.hide_badge;
  const freeHasCredit = can(effectivePlan("free", betaFreePro), "hide_badge");
  return sql`insert into shop_credit_preference (creator_page_id, hidden)
    select p.id, ${hidden}::boolean from creator_page p
    join "user" u on u.id = p.user_id
    left join capability_rollout r on r.capability = 'hide_badge'
    left join capability_cohort m on m.capability = r.capability and m.creator_page_id = p.id
    where p.id = ${shop.creatorPageId} and p.user_id = ${shop.userId}
      and not p.is_demo and p.suspended_at is null and u.suspended_at is null
      and r.status is not distinct from ${grant?.status ?? null}::text
      and m.cohort is not distinct from ${grant?.cohort ?? null}::text
      and u.plan = ${shop.plan} and (${freeHasCredit} or u.plan_until is null or u.plan_until > statement_timestamp())
    on conflict (creator_page_id) do update set hidden = excluded.hidden
    returning hidden`;
}
