import { sql } from "drizzle-orm";
import { newId } from "@/lib/db/id";
import { externalAccess, externalRecipients } from "../outbox/access";
import type { Mode } from "../outbox/policy";

export const pushStore = sql`to_regclass('public.push_subscription') is not null
  and to_regclass('public.delivery_push_once') is not null`;
export const pushRecipients = externalRecipients("web_push");
export const pushAccess = (mode: Mode | null) => externalAccess("web_push", mode);
export const pushMode = (mode: Mode) => mode === "sandbox" ? "sandbox" : "web_push";

// A different sign-in, new opt-in or either rollout changing invalidates queued alerts.
export const audience = sql`encode(sha256(convert_to(jsonb_build_array(p.id,u.id,h.id,h.session_id,
  r.version,c.version,dr.version,dc.version)::text,'UTF8')),'hex')`;

export function destination(mode: Mode) {
  return sql`${pushRecipients}
    join push_subscription h on h.creator_page_id=p.id and h.owner_user_id=u.id
      and h.mode=${pushMode(mode)} and ${pushAccess(mode)}
    join session ps on ps.id=h.session_id and ps.user_id=u.id and ps.expires_at>statement_timestamp()`;
}

export function pushReceipts(mode: Mode) {
  // The last character is the unique device slot (1..5). Each lease can only send to one browser.
  const prefix = newId("dlv").slice(0, -1);
  return sql`union all
    select ${prefix}::text||h.slot::text,e.id,t.recipient,'web_push',${pushMode(mode)}::text,'pending',t.locale,${audience},null
    from recorded e cross join target t join creator_page p on p.id=t.shop ${destination(mode)}
    where u.id=t.recipient`;
}
