import { sql } from "drizzle-orm";
import { externalAccess, externalRecipients } from "@/lib/notifications/outbox/access";
import type { Mode } from "@/lib/notifications/outbox/policy";

export const CONSENT_VERSION = 1;
export const readySql = sql`select to_regclass('public.waitlist_entry') is not null
  and to_regclass('public.waitlist_opening') is not null and to_regclass('public.waitlist_invitation') is not null
  and to_regprocedure('public.require_waitlist_claim(text)') is not null
  and exists(select 1 from pg_attribute where attrelid=to_regclass('public.domain_event') and attname='entry_id' and not attisdropped)
  and exists(select 1 from pg_trigger where tgname='waitlist_shop_closed' and tgrelid=to_regclass('public.creator_page'))
  and exists(select 1 from pg_trigger where tgname='waitlist_menu_closed' and tgrelid=to_regclass('public.service'))
  and exists(select 1 from pg_trigger where tgname='waitlist_account_closed' and tgrelid=to_regclass('public."user"')) as ready`;

// p/u = shop/owner, s = service, w/b = entry/buyer, h/i = opening/invitation.
export const recipients = externalRecipients("waitlist");
export const access = (mode: Mode | null) => externalAccess("waitlist", mode);
export const accepting = (mode: Mode | null) => sql`(${access(mode)} and p.is_published and p.status='waitlist'
  and s.creator_page_id=p.id and s.is_active and s.deleted_at is null)`;
export const generation = (mode: Mode | null) => sql`encode(sha256(convert_to(jsonb_build_array(
  ${mode}::text,p.id,u.id,s.id,r.version,c.version,dr.version,dc.version)::text,'UTF8')),'hex')`;
export const openRound = (mode: Mode | null) => sql`(${accepting(mode)} and h.creator_page_id=p.id
  and h.owner_user_id=u.id and h.service_id=s.id and h.closed_at is null and h.audience_hash=${generation(mode)})`;
export const activeEntry = (mode: Mode | null) => sql`(w.ended_at is null and w.mode=${mode}
  and w.consent_version=${CONSENT_VERSION} and w.creator_page_id=p.id and w.service_id=s.id
  and w.client_user_id=b.id and b.id<>u.id and b.suspended_at is null)`;
export const held = sql`(i.claimed_at is null and i.released_at is null and i.expires_at>statement_timestamp())`;
export const canClaim = (mode: Mode | null) => sql`(${openRound(mode)} and ${activeEntry(mode)} and ${held}
  and i.entry_id=w.id and i.client_user_id=b.id and i.opening_id=h.id)`;

// Salt with the entry to avoid exposing a reusable mailbox fingerprint.
export const mailbox = sql`encode(sha256(convert_to(w.id||':'||b.email,'UTF8')),'hex')`;
export const confirmationPending = sql`(w.email_hash=${mailbox} and b.email_verified and w.email_confirmed_at is null
  and w.joined_at+interval '24 hours'>statement_timestamp() and i.id is null)`;

// Reused for the operator's retry button, the audited retry and actual dispatch.
export function emailDestination(mode: Mode) {
  return sql`select b.email,e.kind,w.id as entry,
      to_char((case when e.kind='waitlist_confirm' then w.joined_at+interval '24 hours' else i.expires_at end)
        at time zone 'Asia/Bangkok','YYYY-MM-DD HH24:MI') as expires
    from domain_event e join waitlist_entry w on w.id=e.entry_id join "user" b on b.id=w.client_user_id
      join service s on s.id=w.service_id join creator_page p on p.id=w.creator_page_id ${recipients}
      left join waitlist_invitation i on i.entry_id=w.id left join waitlist_opening h on h.id=i.opening_id
    where e.id=d.event_id and e.version=1 and d.recipient_id=b.id and d.audience_hash=${generation(mode)}
      and ${activeEntry(mode)} and ${accepting(mode)} and b.email_verified and w.email_hash=${mailbox}
      and ((e.kind='waitlist_confirm' and ${confirmationPending})
        or (e.kind='waitlist_invited' and w.email_confirmed_at is not null and ${canClaim(mode)}))`;
}
