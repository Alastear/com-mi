import { sql } from "drizzle-orm";
import { can, effectivePlan } from "@/lib/billing/plans";
import { CAPABILITIES } from "@/lib/capabilities/registry";
import { live, type Viewer } from "@/lib/notifications/outbox/access";

export const readySql = sql`select to_regclass('public.milestone_balance') is not null
  and to_regclass('public.domain_event') is not null and to_regclass('public.notification_delivery') is not null
  and to_regclass('public.milestone_release') is not null and to_regclass('public.milestone_proposal') is not null
  and to_regclass('public.milestone_refund') is not null
  and (select count(*) from pg_trigger where tgenabled in ('O','A') and (
    (tgrelid=to_regclass('public.milestone_agreement_version') and tgname in ('agreement_immutable','agreement_apply'))
    or (tgrelid=to_regclass('public.payment_record') and tgname='milestone_allocate')
    or (tgrelid=to_regclass('public.payment_allocation') and tgname='allocation_immutable')
    or (tgrelid=to_regclass('public.milestone_delivery') and tgname='milestone_delivery_immutable')
    or (tgrelid=to_regclass('public.milestone_refund') and tgname='milestone_refund_immutable')
    or (tgrelid=to_regclass('public.delivery') and tgname='milestone_delivery_guard')
    or (tgrelid=to_regclass('public.order_milestone') and tgname='milestone_advance')
    or (tgrelid=to_regclass('public."order"') and tgname='milestone_order_guard')))=9 as ready`;

// Existing queries can identify a signed MIL quote even before 0039 is installed.
// Never interpret an unavailable optional store as permission to use legacy actions.
export function staged(order: string) {
  return sql`exists(select from order_quote mq where mq.order_id=${order}
    and mq.accepted_at is not null and left(mq.id,4)='mil_')`;
}

// For delivery d: interim files don't fulfil an order, even with a 100% deposit.
// Recognise all legacy IDs without requiring the optional milestone tables.
export const wholeOrderDelivery = sql`left(d.id,4)<>'msd_'`;

export function noPending(order: string) {
  return sql`not exists(select from payment_record rp where rp.order_id=${order}
    and rp.verified_at is null and rp.voided_at is null and rp.rejected_at is null)`;
}

/** Stale payment forms cannot pay a replacement agreement. Match the
 * deposit or the first approved shortfall, never a not-yet-reviewed balance. */
export function reportGuard(order: string, v: Viewer, creator: boolean, agreement: string, target: number, amount: number) {
  return sql`exists(select from ${parties} join milestone_balance b on b.order_id=o.id
    where o.id=${order} and ${participant(v, creator ? "creator" : "client")} and b.agreement_id=${agreement}
      and b.position=(select min(position) from milestone_balance where order_id=o.id and amount>paid)
      and ${target}::int=case when o.deposit_cents>o.amount_paid_cents then 0 else b.position end
      and ${amount}::int<=case when o.deposit_cents>o.amount_paid_cents then o.deposit_cents-o.amount_paid_cents
        when b.phase in ('released','approved') then b.amount-b.paid else 0 end)`;
}

// Correlated to the order (o). Only new proposals and new consents require
// rollout membership; paid work must remain serviceable during a pilot pause.
export function eligible(beta?: boolean) {
  const internal = ["development", "staging"].includes(process.env.APP_ENV ?? "") && process.env.VERCEL_ENV !== "production";
  const feature = CAPABILITIES.milestones;
  const entitled = (plan: "free" | "pro" | "studio") => can(effectivePlan(plan, beta), feature.entitlement);
  return sql`exists(select from capability_rollout r join capability_cohort c on c.capability=r.capability
    join creator_page shop on shop.id=c.creator_page_id join "user" seller on seller.id=shop.user_id
    where ${feature.implemented} and r.capability='milestones' and c.creator_page_id=o.creator_page_id
      and not shop.is_demo and seller.suspended_at is null and shop.suspended_at is null
      and ((r.status='beta' and c.cohort='beta') or (${internal} and r.status in ('internal','beta') and c.cohort='internal'))
      and case when seller.plan_until<=statement_timestamp() then ${entitled("free")}::boolean
        when seller.plan='studio' then ${entitled("studio")}::boolean when seller.plan='pro' then ${entitled("pro")}::boolean
        else ${entitled("free")}::boolean end for share of r,c,shop,seller)`;
}
export const parties = sql`"order" o join creator_page p on p.id=o.creator_page_id
  join "user" seller on seller.id=p.user_id join "user" buyer on buyer.id=o.client_user_id`;
export function participant(v: Viewer, actor: "creator" | "client") {
  return sql`${live(v)} and p.suspended_at is null and seller.suspended_at is null and buyer.suspended_at is null
    and seller.id<>buyer.id and ${actor === "creator" ? sql`seller.id` : sql`buyer.id`}=${v.userId}`;
}
export function member(order: string, v: Viewer, actor: "creator" | "client") {
  return sql`exists(select from ${parties} where o.id=${order} and ${participant(v,actor)})`;
}
export function canIssue(order: string, v: Viewer, beta?: boolean) {
  return sql`exists(select from ${parties} where o.id=${order} and ${participant(v,"creator")} and ${eligible(beta)}
    and not exists(select from payment_record where order_id=o.id) for share of buyer)`;
}
