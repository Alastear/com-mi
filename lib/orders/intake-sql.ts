import { sql } from "drizzle-orm";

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

type Intake = {
  pageId: string;
  serviceId: string;
  buyerId: string;
  ownerId: string;
  sessionId: string;
} & (
  | { currency: string; invite?: never }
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
      )` : sql`p.currency=${v.currency}`}
    for share of p,s,artist,buyer,ss)`;
}
