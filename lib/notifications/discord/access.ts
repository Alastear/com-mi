import { sql } from "drizzle-orm";
import { newId } from "@/lib/db/id";
import { externalAccess, externalRecipients } from "../outbox/access";
import type { Mode } from "../outbox/policy";

export const discordStore = sql`to_regclass('public.discord_connection') is not null
  and to_regclass('public.discord_bucket') is not null`;

export const discordRecipients = externalRecipients("discord");
export const discordAccess = (mode: Mode | null) => externalAccess("discord", mode);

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
