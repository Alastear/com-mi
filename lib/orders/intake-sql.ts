import { sql } from "drizzle-orm";
import type { PricingService } from "./pricing";

export type Invitation = { id: string; revisionId: string; claimId: string };

// Lock first, then re-read in the next statement of the same Neon batch. A competing
// confirmation, revision, revocation or withdrawal must see the previous commit.
export function lockInviteSql(id: string) {
  return sql`select id from order_invite where id=${id} for update`;
}

// Copy consent in the same INSERT that checks the claim. A JS Date loses PostgreSQL microseconds.
export function claimedAtSql(invite: Invitation) {
  return sql`(select claimed_at from order_invite_claim where id=${invite.claimId})`;
}

export type MenuQuote = PricingService & {
  id: string; depositPercent: number; deliveryDays: number; revisionsIncluded: number;
};

/** A shop lock may have waited behind a service edit. Bind the server's quote to
 * its inputs again in the INSERT. A stale menu yields NULL and aborts the batch;
 * invitation revisions use their own frozen quote instead. */
export function currentTotalSql(menu: MenuQuote, terms: string[], total: number) {
  const tiers = Object.fromEntries(menu.tiers.map(t => [t.id, [t.label, t.priceDeltaCents]]));
  const options = Object.fromEntries(menu.options.map(o => [o.id,
    [o.label, o.priceDeltaCents, o.priceMultiplierBp ?? 0, o.inputType, o.maxQuantity]]));
  return sql`(select ${total}::int from service s join creator_page p on p.id=s.creator_page_id
    where s.id=${menu.id} and s.title=${menu.title} and s.base_price_cents=${menu.basePriceCents}
      and s.deposit_percent=${menu.depositPercent} and s.delivery_days=${menu.deliveryDays}
      and s.revisions_included=${menu.revisionsIncluded} and p.tos=${JSON.stringify(terms)}::jsonb
      and (select coalesce(jsonb_object_agg(t.id,jsonb_build_array(t.label,t.price_delta_cents)),'{}'::jsonb)
        from service_tier t where t.service_id=s.id)=${JSON.stringify(tiers)}::jsonb
      and (select coalesce(jsonb_object_agg(o.id,jsonb_build_array(o.label,o.price_delta_cents,o.price_multiplier_bp,
        o.input_type,o.max_quantity)),'{}'::jsonb) from service_option o where o.service_id=s.id)=${JSON.stringify(options)}::jsonb
    for share of s)`;
}

type Intake = {
  pageId: string;
  serviceId: string;
  buyerId: string;
  ownerId: string;
  sessionId: string;
} & (
  | { currency: string; invite?: never; waitlist?: string }
  | { invite: { id: string; revisionId: string; claimId?: string } }
);

/** Used for both the buyer's claim and the final order insert. A missing shop produces
 * no claim or a NULL in order.creator_page_id, rolling back items, brief and alerts. */
export function admittedShopSql(v: Intake) {
  const i = v.invite;
  return sql`(select p.id from creator_page p
    join service s on s.creator_page_id=p.id and s.id=${v.serviceId}
    join "user" artist on artist.id=p.user_id
    join "user" buyer on buyer.id=${v.buyerId} and buyer.id<>artist.id
    join session ss on ss.user_id=${i?.claimId ? sql`artist.id` : sql`buyer.id`}
    where p.id=${v.pageId} and p.user_id=${v.ownerId} and p.is_published and p.status in ('open','waitlist')
      and p.suspended_at is null and artist.suspended_at is null and buyer.suspended_at is null
      and s.is_active and s.deleted_at is null and ss.id=${v.sessionId} and ss.expires_at>statement_timestamp()
      and ${i ? sql`exists (
        select 1 from order_invite i join order_invite_revision r on r.invite_id=i.id
        where i.id=${i.id} and i.creator_page_id=p.id and i.service_id=s.id and i.created_by_user_id=artist.id
          and lower(i.email)=lower(buyer.email) and i.revoked_at is null and i.confirmed_at is null
          and (i.expires_at is null or i.expires_at>statement_timestamp())
          and r.id=${i.revisionId} and r.superseded_at is null and r.accepted_at is null
          ${i.claimId ? sql`and exists (select 1 from order_invite_claim c
            where c.id=${i.claimId} and c.invite_id=i.id and c.revision_id=r.id and c.user_id=buyer.id
              and c.withdrawn_at is null and c.rejected_at is null)` : sql``}
      )` : sql`p.currency=${v.currency} and ${v.waitlist ? sql`p.status='waitlist'` :
        sql`(p.status='open' or not exists(select 1 from capability_cohort wc
          where wc.capability='waitlist' and wc.creator_page_id=p.id))`}`}
    for share of p,s,artist,buyer,ss)`;
}
