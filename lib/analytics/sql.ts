import { sql } from "drizzle-orm";
import { REPORT_ZONE, type ReportRange } from "./range";

/** One database snapshot; timestamps and client IDs stay in SQL. shopId is supplied by the owner guard. */
export function activityReportSql(shopId: string, range: ReportRange) {
  const from = sql`${range.from}::date`;
  const to = sql`${range.to}::date`;
  const openStates = sql`('accepted','in_progress','in_review','revision_requested','delivered')`;
  return sql`
    with owned as (
      select id, client_user_id, status, currency, created_at, completed_at
      from "order" where creator_page_id = ${shopId}
    ), events as (
      select m.order_id,
        min(m.created_at) filter (where m.event_type = 'quote_accepted' or m.event_data->>'to' = 'accepted') as accepted_at,
        min(m.created_at) filter (where m.event_data->>'to' = 'completed') as completed_at,
        bool_or(m.event_data->>'to' = 'cancelled' and m.event_data->>'from' in ('requested','reviewing','quoted')) as cancelled_before_accept
      from owned o join message m on m.order_id = o.id
      where m.is_system_event and m.event_type in ('status_changed','quote_accepted')
      group by m.order_id
    ), quotes as (
      select q.order_id, min(q.accepted_at) as at from owned o join order_quote q on q.order_id = o.id
      where q.accepted_at is not null group by q.order_id
    ), invites as (
      -- The invite-confirmed message precedes acceptance. Only a confirmed invite linked to its order counts.
      select order_id, min(confirmed_at) as at from order_invite
      where creator_page_id = ${shopId} and order_id is not null and confirmed_at is not null group by order_id
    ), facts as (
      select o.client_user_id, o.status, e.cancelled_before_accept,
        (o.created_at at time zone ${REPORT_ZONE})::date as requested,
        (least(e.accepted_at, q.at, i.at) at time zone ${REPORT_ZONE})::date as accepted,
        (coalesce(o.completed_at, e.completed_at) at time zone ${REPORT_ZONE})::date as completed
      from owned o left join events e on e.order_id = o.id
      left join quotes q on q.order_id = o.id left join invites i on i.order_id = o.id
    ), counts as (
      select day, count(*) filter (where metric='request')::int as requests,
        count(*) filter (where metric='accept')::int as accepted, count(*) filter (where metric='finish')::int as completed
      from facts f cross join lateral (values ('request', f.requested), ('accept', f.accepted), ('finish', f.completed)) as v(metric, day)
      where day between ${from} and ${to} group by day
    ), payments as (
      select (p.paid_at at time zone ${REPORT_ZONE})::date as day, o.currency, sum(p.amount_cents)::text as cents
      from owned o join payment_record p on p.order_id = o.id
      where p.verified_at is not null and p.voided_at is null and p.rejected_at is null
        and p.paid_at >= (${from}::timestamp at time zone ${REPORT_ZONE})
        and p.paid_at < ((${to} + 1)::timestamp at time zone ${REPORT_ZONE})
      group by day, o.currency
    ), receipts as (
      select day, jsonb_object_agg(currency, cents) as amounts from payments group by day
    ), days as (
      select ${from} + n as day from generate_series(0, ${to} - ${from}) as s(n)
    ), returning_clients as (
      select client_user_id from facts group by client_user_id
      having min(accepted) < ${from} and bool_or(accepted between ${from} and ${to})
    )
    select (select jsonb_agg(jsonb_build_object('day', d.day, 'requests', coalesce(c.requests, 0),
        'accepted', coalesce(c.accepted, 0), 'completed', coalesce(c.completed, 0),
        'receipts', coalesce(r.amounts, '{}'::jsonb)) order by d.day)
      from days d left join counts c using(day) left join receipts r using(day)) as days,
      count(*) > 0 as has_orders,
      count(*) filter (where status in ${openStates})::int as open_now,
      (select count(*)::int from returning_clients) as returning_clients,
      count(*) filter (where requested <= ${to} and (
        (accepted is null and (status in ${openStates} or status='completed' or (status='cancelled' and cancelled_before_accept is not true)))
        or (status='completed' and completed is null)))::int as undated_orders,
      min(least(accepted, completed))::text as first_evidence
    from facts`;
}
