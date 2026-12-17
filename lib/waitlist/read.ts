import { sql } from "drizzle-orm";
import { live, type Viewer } from "@/lib/notifications/outbox/access";
import type { Mode } from "@/lib/notifications/outbox/policy";
import { remainingCapacity } from "@/lib/orders/capacity";
import { accepting, access, activeEntry, canClaim, confirmationPending, held, mailbox, openRound, recipients } from "./access";
import { lastOpening, waiting, type Menu } from "./sql";

export type ClientRow = Menu & {
  entry: string | null; invitation: string | null; expires: string | null;
  state: "join" | "waiting" | "invited" | "expired" | "paused";
  email: "available" | "off" | "pending" | "confirmed" | "expired";
  title: string | null; name: string | null; handle: string | null; slug: string | null;
};

/** The service page can see only this viewer's entry. The buyer's list also allows
 * withdrawal from hidden services, without exposing their latest private titles. */
export function clientSql(v: Viewer | null, mode: Mode | null, menu?: Menu) {
  const visible = sql`p.is_published and p.suspended_at is null and u.suspended_at is null and s.is_active and s.deleted_at is null`;
  return sql`select p.id as shop,s.id as service,w.id as entry,
      case when ${canClaim(mode)} then i.id end as invitation,
      case when ${canClaim(mode)} then to_char(i.expires_at at time zone 'Asia/Bangkok','YYYY-MM-DD HH24:MI') end as expires,
      case when ${canClaim(mode)} then 'invited' when i.id is not null then 'expired'
        when not coalesce(${accepting(mode)},false) or (w.id is not null and not coalesce(${activeEntry(mode)},false)) then 'paused'
        when w.id is null then 'join' else 'waiting' end as state,
      case when w.id is null and b.email_verified then 'available'
        when w.email_hash is null or (i.id is not null and w.email_confirmed_at is null) then 'off'
        when not b.email_verified or w.email_hash<>${mailbox} then 'expired'
        when w.email_confirmed_at is not null then 'confirmed'
        when ${confirmationPending} then 'pending' else 'expired' end as email,
      case when ${visible} then s.title end as title,case when ${visible} then p.display_name end as name,
      case when ${visible} then u.handle end as handle,case when ${visible} then s.slug end as slug
    from creator_page p ${recipients} join service s on s.creator_page_id=p.id
    left join "user" b on b.id=${v?.userId ?? null}
    left join waitlist_entry w on w.service_id=s.id and w.client_user_id=b.id and w.ended_at is null and w.creator_page_id=p.id
    left join waitlist_invitation i on i.entry_id=w.id left join waitlist_opening h on h.id=i.opening_id
    where ${v ? live(v) : sql`true`} and ${menu ? sql`p.id=${menu.shop} and s.id=${menu.service}
      and dc.creator_page_id is not null and p.status='waitlist' and ${visible}` : sql`w.id is not null`}
    order by expires nulls last,w.joined_at desc`;
}

export type StudioRow = Menu & {
  title: string; enabled: boolean; accepting: boolean; previous: string | null; opening: string | null;
  capacity: number | null; hours: number | null; reserved: number; claimed: number; waiting: number;
  eligible: number; next: string | null; available: number;
};

/** Aggregate only. No list of people, addresses or controls to jump the FIFO. */
export function studioSql(v: Viewer, mode: Mode | null, auctions = false) {
  return sql`select p.id as shop,s.id as service,s.title,coalesce(${access(mode)},false) as enabled,
      coalesce(${accepting(mode)} and (h.id is null or ${openRound(mode)}),false) as accepting,
      ${lastOpening} as previous,h.id as opening,h.capacity,h.ttl_hours as hours,
      seats.reserved,seats.claimed,seats.next,line.waiting,line.eligible,
      greatest(0,least(20,${remainingCapacity(true, undefined, undefined, auctions)}))::int as available
    from creator_page p ${recipients} join service s on s.creator_page_id=p.id
    left join waitlist_opening h on h.service_id=s.id and h.creator_page_id=p.id and h.closed_at is null
    cross join lateral (
      select count(*)::int as waiting,count(*) filter(where w.joined_at<=h.opened_at)::int as eligible
      from waitlist_entry w join "user" b on b.id=w.client_user_id where ${waiting(mode)}
    ) line
    cross join lateral (
      select count(*) filter(where ${held} and w.ended_at is null)::int as reserved,
        count(i.claimed_at)::int as claimed,
        to_char(min(i.expires_at) filter(where ${held} and w.ended_at is null) at time zone 'Asia/Bangkok','YYYY-MM-DD HH24:MI') as next
      from waitlist_invitation i join waitlist_entry w on w.id=i.entry_id where i.opening_id=h.id
    ) seats
    where u.id=${v.userId} and ${live(v)} and dc.creator_page_id is not null and not p.is_demo
      and ((s.is_active and s.deleted_at is null) or h.id is not null)
    order by s.sort_order,s.id`;
}
