import { sql } from "drizzle-orm";
import { can, effectivePlan } from "@/lib/billing/plans";
import { CAPABILITIES } from "@/lib/capabilities/registry";
import { HOLD_HOURS } from "@/lib/listings/rules";
import type { Mode } from "./policy";

export type Viewer = { userId: string; sessionId: string };

// Fixed-price bookings start accepted. Identify them by the frozen base item
// so older databases never need the optional listing tables. Do not revive a
// delayed notice for an ordinary commission the artist already accepted.
export const newOrderWindow = sql`(o.status='requested' or (o.status='accepted' and o.service_id is null
  and d.created_at > statement_timestamp()-make_interval(hours=>${HOLD_HOURS})
  and exists(select 1 from order_item i where i.order_id=o.id and i.kind='base' and left(i.source_id,4)='lst_')))`;
export function live(v: Viewer, admin = false) {
  return sql`exists(select 1 from session ss join "user" a on a.id=ss.user_id
    where ss.id=${v.sessionId} and a.id=${v.userId} and ss.expires_at > statement_timestamp() and a.suspended_at is null
      ${admin ? sql`and a.role='admin'` : sql``})`;
}

export const recipients = sql`
  join "user" u on u.id=p.user_id
  left join capability_rollout r on r.capability='notification_outbox'
  left join capability_cohort c on c.capability='notification_outbox' and c.creator_page_id=p.id`;

export function active(mode: Mode | null) {
  return sql`(${mode !== null} and not p.is_demo and p.suspended_at is null and u.suspended_at is null
    and ((r.status='beta' and c.cohort='beta') or (${mode === "sandbox"} and r.status in ('internal','beta') and c.cohort='internal')))`;
}

type ExternalChannel = "discord" | "web_push" | "waitlist" | "auctions";

export function externalRecipients(channel: ExternalChannel) {
  return sql`${recipients}
    left join capability_rollout dr on dr.capability=${channel}
    left join capability_cohort dc on dc.capability=${channel} and dc.creator_page_id=p.id`;
}

// Both the outbox and the specific channel have to be active. Recheck plan expiry in
// the statement making the write or handing a single destination to the worker.
export function externalAccess(channel: ExternalChannel, mode: Mode | null, beta?: boolean) {
  const capability = CAPABILITIES[channel];
  const allowed = (plan: "free" | "pro" | "studio") => can(effectivePlan(plan, beta), capability.entitlement);
  return sql`(${capability.implemented} and ${active(mode)}
    and ((dr.status='beta' and dc.cohort='beta')
      or (${mode === "sandbox"} and dr.status in ('internal','beta') and dc.cohort='internal'))
    and case when u.plan_until<=statement_timestamp() then ${allowed("free")}::boolean
      when u.plan='studio' then ${allowed("studio")}::boolean when u.plan='pro' then ${allowed("pro")}::boolean
      else ${allowed("free")}::boolean end)`;
}
