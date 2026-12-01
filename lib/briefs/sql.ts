import { sql } from "drizzle-orm";
import type { BriefForm, PublicBrief } from "./form";
import type { BriefShop } from "./policy";

export type BriefGuard = { shop: BriefShop; serviceId: string; expired: boolean };
export const briefStorageReadySql = sql`select to_regclass('public.brief_form') is not null
  and to_regclass('public.brief_form_version') is not null and to_regclass('public.order_brief_snapshot') is not null as ready`;

/** Match the inputs to the shared access policy at the write boundary, not a plan or cohort from the client. */
function currentService({ shop, serviceId, expired }: BriefGuard) {
  const release = shop.rollouts.custom_brief;
  return sql`from service s join creator_page p on p.id = s.creator_page_id join "user" u on u.id = p.user_id
    left join capability_rollout r on r.capability = 'custom_brief'
    left join capability_cohort m on m.capability = r.capability and m.creator_page_id = p.id
    where s.id = ${serviceId} and s.deleted_at is null and p.id = ${shop.creatorPageId} and u.id = ${shop.userId}
      and (p.suspended_at is not null) = ${shop.shopSuspended} and (u.suspended_at is not null) = ${shop.userSuspended}
      and p.is_demo = ${shop.isDemo} and u.plan = ${shop.plan}
      and coalesce(u.plan_until <= statement_timestamp(), false) = ${expired}
      and r.status is not distinct from ${release?.status ?? null}::text
      and m.cohort is not distinct from ${release?.cohort ?? null}::text`;
}

/** A single statement claims the revision, optionally appends a version, and swaps the publication pointer. */
export function writeFormSql(guard: BriefGuard, revision: number, form: BriefForm, publishId: string | null) {
  const definition = JSON.stringify(form);
  return sql`with written as (
    insert into brief_form (service_id, draft, revision, published_version_id)
    select s.id, ${definition}::jsonb, 1, ${publishId}::text ${currentService(guard)}
      and (${revision}::int = 0 or exists (select 1 from brief_form b where b.service_id = s.id and b.revision = ${revision}))
      and (${publishId === null} or exists (select 1 from brief_form b where b.service_id = s.id and b.draft = ${definition}::jsonb))
      and (${publishId === null} or not exists (select 1 from brief_form b join brief_form_version v on v.id = b.published_version_id
        where b.service_id = s.id and v.definition = ${definition}::jsonb))
    on conflict (service_id) do update set draft = excluded.draft, revision = brief_form.revision + 1,
      published_version_id = coalesce(excluded.published_version_id, brief_form.published_version_id)
      where brief_form.revision = ${revision}
    returning service_id, draft, revision, published_version_id
  ), archived as (
    insert into brief_form_version (id, service_id, definition)
    select published_version_id, service_id, draft from written where ${publishId !== null} returning id
  ) select w.revision, s.slug from written w join service s on s.id = w.service_id`;
}

/** A stale check yields NULL in the snapshot's required version column, rolling back the entire order batch. */
export function insertBriefSnapshotSql(orderId: string, guard: BriefGuard, publishedId: string | null | undefined, shown: PublicBrief) {
  return sql`insert into order_brief_snapshot (order_id, version_id, fields)
    values (${orderId}, (select ${shown.versionId}::text ${currentService(guard)}
      and s.is_active and p.is_published and p.suspended_at is null and p.status in ('open', 'waitlist')
      ${publishedId === undefined ? sql`` : sql`and (select b.published_version_id from brief_form b where b.service_id = s.id) is not distinct from ${publishedId}::text`}),
      ${JSON.stringify(shown.fields)}::jsonb)`;
}
export function isStaleBriefSnapshot(err: unknown) {
  for (let i = 0; i < 6 && err && typeof err === "object"; i++) {
    const e = err as { code?: string; table?: string; column?: string; table_name?: string; column_name?: string; cause?: unknown };
    if (e.code === "23502" && (e.table ?? e.table_name) === "order_brief_snapshot" && (e.column ?? e.column_name) === "version_id") return true;
    err = e.cause;
  }
  return false;
}
