import { sql } from "drizzle-orm";
import { CAPABILITIES } from "@/lib/capabilities/registry";
import { newId } from "@/lib/db/id";
import { mediaReferencedSql } from "@/lib/media/references";
import { live, type Viewer } from "@/lib/notifications/outbox/access";
import { activeLimitSql } from "@/lib/orders/capacity";
import { assertTransition } from "@/lib/orders/state-machine";
import { HOLD_HOURS, type ChangeStatus, type Offer, type Purchase } from "./rules";

// No optional table references before the migration. Fail closed on an incomplete installation.
export const storeSql = sql`select to_regclass('public.listing') is not null
  and to_regclass('public.listing_version') is not null and to_regclass('public.listing_reservation') is not null
  and to_regclass('public.listing_live_slot') is not null and to_regclass('public.listing_live_client') is not null
  and to_regclass('public.listing_retry') is not null
  and (select count(*) from pg_trigger where tgenabled in ('O','A') and
    ((tgname='listing_immutable' and tgrelid=to_regclass('public.listing_version'))
      or (tgname='listing_payment_window' and tgrelid=to_regclass('public.payment_record'))
      or (tgname='listing_settlement' and tgrelid=to_regclass('public."order"'))))=3 as ready`;

export const shop = sql`creator_page p join "user" u on u.id=p.user_id
  join capability_rollout g on g.capability='listings'
  join capability_cohort c on c.capability=g.capability and c.creator_page_id=p.id`;
const valid = sql`not p.is_demo and u.suspended_at is null and p.suspended_at is null`;
export function access() {
  const internal = process.env.APP_ENV === "development" || process.env.APP_ENV === "staging";
  return sql`(${CAPABILITIES.listings.implemented} and ${valid} and
    ((g.status='beta' and c.cohort='beta') or (${internal} and g.status in ('internal','beta') and c.cohort='internal')))`;
}
export const payout = sql`(nullif(p.bank_account_number,'') is not null
  or (p.currency='THB' and coalesce(nullif(p.promptpay_id,''),nullif(p.true_wallet_phone,'')) is not null))`;
export const open = sql`p.is_published and p.status='open' and ${payout}`;
export const image = sql`m.owner_user_id=u.id and m.access='public' and m.kind='listing' and m.content_type='image/webp' and m.order_id is null`;
const current = sql`join listing l on l.creator_page_id=p.id
  join listing_version v on v.listing_id=l.id and v.revision=l.revision`;
const sold = sql`(select count(*)::int from listing_reservation r where r.listing_id=l.id and r.sold_at is not null)`;

/** Recheck a listing upload at registration, even if the signed PUT predates a pause. */
export function coverAccessSql(owner: Viewer) {
  return sql`exists(select 1 from ${shop} where u.id=${owner.userId} and ${live(owner)}
    and ${access()} for share of p,u,g,c)`;
}

// Lock storage, then creator_page, then take a fresh statement snapshot. Retain
// existing publications on downgrade; new ones must fit the current limit.
export function saveSql(owner: Viewer, page: string, x: Offer, beta?: boolean) {
  const limit = activeLimitSql("active_listings", beta);
  const quota = limit && x.status === "published" ? sql`and (
    exists(select 1 from listing where id=${x.id} and creator_page_id=p.id and status='published')
    or (select count(*) from listing l where l.creator_page_id=p.id and l.status in ('published','auction') and ${sold}<l.slots)<${limit})` : sql``;
  const write = x.revision === 0 ? sql`
    insert into listing as l(id,creator_page_id,kind,slots,status)
    select ${x.id},id,${x.kind},${x.slots},${x.status} from allowed on conflict (id) do nothing` : sql`
    update listing l set revision=l.revision+1,status=${x.status},updated_at=statement_timestamp()
    from allowed a where l.id=${x.id} and l.creator_page_id=a.id and l.revision=${x.revision}
      and l.kind=${x.kind} and l.slots=${x.slots} and ${sold}<l.slots and l.status not in ('archived','auction')
      and (${x.status}<>'draft' or l.status='draft') and (${x.status}<>'paused' or l.status='paused')`;
  return sql`with allowed as (
    select p.id from ${shop} join media m on m.id=${x.cover}
    where p.id=${page} and u.id=${owner.userId} and ${live(owner)} and ${access()} and ${image}
      and p.currency=${x.currency} ${quota}
    for share of u,g,c,m
  ), written as (${write} returning l.id,l.revision)
    insert into listing_version(listing_id,revision,title,description,rights,cover_media_id,currency,price_cents,delivery_days)
    select id,revision,${x.title},${x.description},${x.rights},${x.cover},${x.currency},${x.price * 100},${x.days}
    from written returning revision`;
}

export function stopSql(owner: Viewer, page: string, x: ChangeStatus) {
  return sql`with allowed as (
    select p.id from ${shop} where p.id=${page} and u.id=${owner.userId} and ${live(owner)} and ${access()}
    for share of u,g,c
  ), written as (
    update listing l set status=${x.status},revision=l.revision+1,updated_at=statement_timestamp()
    from allowed a where l.id=${x.id} and l.creator_page_id=a.id and l.revision=${x.revision} and l.status not in ('archived','auction')
      and (${x.status}='archived' or (l.status='published' and ${sold}<l.slots)) returning l.id,l.revision
  ) insert into listing_version(listing_id,revision,title,description,rights,cover_media_id,currency,price_cents,delivery_days)
    select w.id,w.revision,v.title,v.description,v.rights,v.cover_media_id,v.currency,v.price_cents,v.delivery_days
    from written w join listing_version v on v.listing_id=w.id and v.revision=w.revision-1 returning revision`;
}

// Covers have their own lifetime because legacy deployments cannot query listing_version.
// Keep the exact public preview sold to each client, even after edits or archival.
export function syncCoversSql(owner: string) {
  return sql`with covers as (
    select v.cover_media_id from listing_version v join listing l on l.id=v.listing_id
    join creator_page p on p.id=l.creator_page_id where p.user_id=${owner} and
      ((l.status<>'archived' and l.revision=v.revision) or exists(select 1 from listing_reservation r
        where r.listing_id=l.id and r.revision=v.revision))
  ) update media m set status=case when m.status='linked' then 'orphan' else 'linked' end,
      orphaned_at=case when m.status='linked' then statement_timestamp() else null end
    where m.owner_user_id=${owner} and m.kind='listing' and m.access='public'
      and ((m.status='orphan' and m.id in (select cover_media_id from covers))
        or (m.status='linked' and m.id not in (select cover_media_id from covers) and not ${mediaReferencedSql(sql`m.id`)}))`;
}

// These predicates are also used to project availability between scheduled sweeps.
const pending = sql`exists(select 1 from payment_record pay where pay.order_id=o.id
  and pay.verified_at is null and pay.rejected_at is null and pay.voided_at is null)`;
export const due = sql`(r.released_at is null and r.sold_at is null and r.expires_at<=statement_timestamp()
  and o.status='accepted' and o.amount_paid_cents=0 and not ${pending}
  and not exists(select 1 from payment_record pay where pay.order_id=o.id and pay.verified_at is not null
    and pay.rejected_at is null and pay.voided_at is null))`;
const occupied = sql`(select count(*)::int from listing_reservation r join "order" o on o.id=r.order_id
  where r.listing_id=l.id and r.released_at is null and not ${due})`;
const terms = sql`encode(sha256(convert_to(p.tos::text,'UTF8')),'hex')`;
const fields = sql`l.id,l.kind,l.slots,l.revision,v.title,v.description,v.rights,v.currency,v.price_cents,v.delivery_days,
  m.url,l.slots-${occupied} as available`;
export type Listing = {
  id: string; kind: "adopt" | "ych"; slots: number; revision: number; title: string; description: string;
  rights: string; currency: string; price_cents: number; delivery_days: number; url: string; available: number;
};
export type StudioListing = Omit<Listing, "url"> & {
  url: string | null; cover_media_id: string; sold: number; status: "draft" | "published" | "paused" | "archived" | "sold" | "auction";
};
export type PublicOffer = Listing & { owner: string; page: string; handle: string; tos: string[]; terms: string };

export function studioSql(owner: Viewer, page: string) {
  return sql`select ${fields},v.cover_media_id,${sold} as sold,
      case when l.status not in ('archived','auction') and ${sold}>=l.slots then 'sold' else l.status end as status
    from ${shop} ${current} left join media m on m.id=v.cover_media_id and ${image}
    where u.id=${owner.userId} and p.id=${page} and ${live(owner)} and ${valid}
    order by (l.status='archived'),l.updated_at desc,l.id desc`;
}

const publicFrom = sql`from ${shop} ${current} join media m on m.id=v.cover_media_id and ${image}`;
const published = () => sql`${access()} and ${open} and l.status='published' and v.currency=p.currency and ${sold}<l.slots`;
export function publicSql(target: { page: string } | { id: string }) {
  return "id" in target ? sql`select ${fields},p.id as page,u.id as owner,u.handle,p.tos,${terms} as terms
    ${publicFrom} where l.id=${target.id} and ${published()}` :
    sql`select ${fields} ${publicFrom} where p.id=${target.page} and ${published()} order by l.created_at desc,l.id desc`;
}

export type Checkout = Pick<Purchase, "id" | "revision" | "request" | "terms">;

// A NULL shop aborts the order, timeline and receipt. The immutable revision
// pins the terms of sale; shop terms can change independently and are bound too.
export function admittedListingSql(buyer: Viewer, x: Checkout, page: string, owner: string) {
  return sql`(select p.id ${publicFrom}
    join "user" b on b.id=${buyer.userId} and b.id<>u.id and b.suspended_at is null
    join session ss on ss.id=${buyer.sessionId} and ss.user_id=b.id and ss.expires_at>statement_timestamp()
    where p.id=${page} and u.id=${owner} and l.id=${x.id} and v.revision=${x.revision}
      and ${terms}=${x.terms} and ${published()}
    for share of u,g,c,b,ss)`;
}

// Always attempt one insert. No available slot => NOT NULL violation rolls back
// the entire Neon batch, including the order and any transactional notifications.
export function reserveSql(order: string, buyer: string, x: Checkout) {
  return sql`insert into listing_reservation(order_id,listing_id,revision,client_user_id,request_id,slot,reserved_at,expires_at)
    values(${order},${x.id},${x.revision},${buyer},${x.request},
      (select n from listing l join listing_version v on v.listing_id=l.id and v.revision=l.revision
       join "order" o on o.id=${order} and o.creator_page_id=l.creator_page_id and o.client_user_id=${buyer}
       cross join lateral generate_series(1,l.slots) n
       where l.id=${x.id} and l.status='published' and l.revision=${x.revision} and o.status='accepted'
         and o.total_cents=v.price_cents and o.currency=v.currency and o.deposit_cents=o.total_cents
         and not exists(select 1 from listing_reservation r where r.listing_id=l.id and r.slot=n and r.released_at is null)
       order by n limit 1),statement_timestamp(),statement_timestamp()+make_interval(hours=>${HOLD_HOURS}))`;
}

export function previousSql(buyer: Viewer, id: string, request?: string) {
  return sql`select o.code from listing_reservation r join "order" o on o.id=r.order_id
    where r.listing_id=${id} and r.client_user_id=${buyer.userId} and o.client_user_id=${buyer.userId} and ${live(buyer)}
      and ((${request ?? null}::text=r.request_id) or (r.released_at is null and not ${due}))
    order by (r.request_id=${request ?? null}) desc limit 1`;
}

export function contractSql(order: string, viewer: string) {
  return sql`select l.kind,v.title,v.description,v.rights,v.delivery_days,m.url,r.slot,
      r.expires_at::text as expires,ceil(extract(epoch from (r.expires_at-statement_timestamp()))*1000)::float8 as remaining,
      ${pending} as pending,${due} as elapsed,
      (r.released_at is null and r.sold_at is null and o.amount_paid_cents=0) as awaiting
    from listing_reservation r join "order" o on o.id=r.order_id join creator_page p on p.id=o.creator_page_id
    join "user" u on u.id=p.user_id join listing l on l.id=r.listing_id
    join listing_version v on v.listing_id=l.id and v.revision=r.revision
    left join media m on m.id=v.cover_media_id and ${image}
    where o.id=${order} and (o.client_user_id=${viewer} or p.user_id=${viewer})`;
}

export function dueSql(limit: number, codes?: readonly string[] | null, listing?: string, page?: string) {
  return sql`select o.id,o.code from listing_reservation r join "order" o on o.id=r.order_id
    where ${due} ${listing ? sql`and r.listing_id=${listing}` : sql``}
    ${page ? sql`and o.creator_page_id=${page}` : sql``}
    ${codes?.length ? sql`and o.code in (${sql.join(codes.map(c => sql`${c}`), sql`,`)})` : sql``}
    order by r.expires_at,o.id limit ${limit}`;
}

// Only after lockOrder in a separate statement. A transfer that arrived while
// waiting on the lock is visible now, even when it did not update the order.
export function expireSql(order: string) {
  assertTransition("accepted", "expired", "system");
  return sql`with moved as (
    update "order" o set status='expired',updated_at=statement_timestamp() from listing_reservation r
    where o.id=${order} and r.order_id=o.id and ${due} returning o.id,o.code,o.creator_page_id,o.client_user_id
  ), history as (
    insert into message(id,order_id,is_system_event,event_type,event_data)
    select ${newId("msg")},id,true,'status_changed','{"actor":"system","from":"accepted","to":"expired"}'::jsonb from moved
  ) insert into notification(id,user_id,type,data,url,entity_type,entity_id)
    select n.id,n.recipient,'order_status_changed',jsonb_build_object('code',o.code,'from','accepted','to','expired'),
      n.prefix||o.code,'order',o.id from moved o join creator_page p on p.id=o.creator_page_id
      cross join lateral (values (${newId("ntf")}::text,o.client_user_id,'/my/requests/'),
        (${newId("ntf")}::text,p.user_id,'/orders/')) n(id,recipient,prefix) returning id`;
}
