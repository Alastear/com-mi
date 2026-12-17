import { sql } from "drizzle-orm";
import type { Mode } from "./policy";

export type Viewer = { userId: string; sessionId: string };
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
