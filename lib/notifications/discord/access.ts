import { sql } from "drizzle-orm";
import { can, effectivePlan } from "@/lib/billing/plans";
import { CAPABILITIES } from "@/lib/capabilities/registry";
import { newId } from "@/lib/db/id";
import { active, recipients } from "../outbox/access";
import type { Mode } from "../outbox/policy";

export const discordStore = sql`to_regclass('public.discord_connection') is not null
  and to_regclass('public.discord_bucket') is not null`;

export const discordRecipients = sql`${recipients}
  left join capability_rollout dr on dr.capability='discord'
  left join capability_cohort dc on dc.capability='discord' and dc.creator_page_id=p.id`;

// Re-evaluate the entitlement at the SQL write and send boundaries, even for a background worker.
export function discordAccess(mode: Mode | null) {
  const allowed = (plan: "free" | "pro" | "studio") => can(effectivePlan(plan), CAPABILITIES.discord.entitlement);
  return sql`(${CAPABILITIES.discord.implemented} and ${active(mode)}
    and ((dr.status='beta' and dc.cohort='beta')
      or (${mode === "sandbox"} and dr.status in ('internal','beta') and dc.cohort='internal'))
    and case when u.plan_until<=statement_timestamp() then ${allowed("free")}::boolean
      when u.plan='studio' then ${allowed("studio")}::boolean when u.plan='pro' then ${allowed("pro")}::boolean
      else ${allowed("free")}::boolean end)`;
}

export const discordMode = (mode: Mode) => mode === "sandbox" ? "sandbox" : "discord";

// Connection identity, both pilot generations and the switch version must still match.
export const audience = sql`encode(sha256(convert_to(jsonb_build_array(p.id,u.id,h.id,h.version,
  r.version,c.version,dr.version,dc.version)::text,'UTF8')),'hex')`;

export function destination(mode: Mode) {
  return sql`${discordRecipients} join discord_connection h on h.creator_page_id=p.id and h.owner_user_id=u.id
    and h.enabled and h.verified_at is not null and h.mode=${discordMode(mode)} and ${discordAccess(mode)}`;
}

/** Only the transaction which won the event can queue this channel. No backfill on connect. */
export function discordReceipt(mode: Mode) {
  return sql`union all
    select ${newId("dlv")}::text,e.id,t.recipient,'discord',${discordMode(mode)}::text,'pending',t.locale,${audience},null
    from recorded e cross join target t join creator_page p on p.id=t.shop ${destination(mode)}
    where u.id=t.recipient`;
}
