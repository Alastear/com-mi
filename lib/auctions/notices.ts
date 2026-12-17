import { sql, type SQL } from "drizzle-orm";
import { newId } from "@/lib/db/id";
import type { Mode } from "@/lib/notifications/outbox/policy";
import { ENDING_MINUTES } from "./rules";
import { current, rounds, unresolved } from "./access";

// Buyer alerts are in-app only. Record the event, bell and REL receipt in the
// same transaction. There is no external outbid queue to arrive after a win.
// The source returns (auction_id, version); audience returns (recipient, code).
export function notices(kind: "auction_bid" | "auction_ending" | "auction_closed" | "auction_offered",
  mode: Mode | null, source: SQL, audience: SQL) {
  const type = kind === "auction_bid" ? "auction_outbid" : kind === "auction_closed" ? "auction_won" : kind;
  return sql`events as (
    insert into domain_event(id,kind,auction_id,version)
      select ${newId("evt")},${kind},s.auction_id,s.version from (${source}) s
      on conflict (auction_id,kind,version) do nothing returning id,auction_id
  ), alerts as (
    select e.id as event,e.auction_id,b.id as recipient,q.code,case when b.locale='en' then 'en' else 'th' end as locale
    from events e cross join lateral (${audience}) q join "user" b on b.id=q.recipient
    where b.suspended_at is null
  ), bells as (
    insert into notification(id,user_id,type,data,url,entity_type,entity_id,created_at)
      select 'ntf_'||upper(substr(replace(gen_random_uuid()::text,'-',''),1,22)),recipient,${type},
        case when code is null then '{}'::jsonb else jsonb_build_object('code',code) end,
        coalesce('/my/requests/'||code,'/my/requests#auctions'),'auction',auction_id,statement_timestamp()
      from alerts
  ), receipts as (
    insert into notification_delivery(id,event_id,recipient_id,channel,mode,status,locale,accepted_at)
      select 'dlv_'||upper(substr(replace(gen_random_uuid()::text,'-',''),1,22)),event,recipient,'in_app',${mode ?? "off"},'sent',locale,statement_timestamp()
      from alerts
  )`;
}

// Remove time-sensitive calls to action once they cease to apply; retain the
// receipt and append-only bid history. The destination always reads fresh state.
export const clearNotices = sql`delete from notification where entity_type='auction'
  and entity_id in (select auction_id from closed) and type in ('auction_outbid','auction_ending','auction_offered')`;

// Apply the same filter before LIMIT and again after the lock. Otherwise a
// suspended shop can occupy every reminder slot on each pass until it closes.
export const endingDue = sql`${current} and ${unresolved} and a.offered_bid_id is null and a.version>0
  and a.ends_at>statement_timestamp() and a.ends_at<=statement_timestamp()+make_interval(mins=>${ENDING_MINUTES})
  and u.suspended_at is null and p.suspended_at is null
  and not exists(select 1 from domain_event e where e.auction_id=a.id and e.kind='auction_ending')`;

export function endingSql(id: string, mode: Mode) {
  return sql`with ${notices("auction_ending", mode, sql`
    select a.id as auction_id,1 as version from ${rounds} where a.id=${id} and ${endingDue}`,
  sql`select distinct client_user_id as recipient,null::text as code from bid
    where auction_id=e.auction_id and result='accepted'`)}
  select id from events`;
}
