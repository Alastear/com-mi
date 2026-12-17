import { sql, type SQL } from "drizzle-orm";
import { newId } from "@/lib/db/id";
import type { Viewer } from "@/lib/notifications/outbox/access";
import { eligible, noPending, participant, parties } from "./access";
import { total, type Command, type Stage } from "./rules";

/** Include in the quote writer's locked batch, using the newly inserted quote only. */
export function scheduleSql(id: string, stages: Stage[]) {
  return sql`insert into milestone_agreement_version(id,order_id,quote_id,revision,stages,total_cents,deposit_cents,currency,proposed_by)
    select q.id,o.id,q.id,1,${JSON.stringify(stages)}::jsonb,q.total_cents,q.deposit_cents,o.currency,q.created_by_user_id
    from order_quote q join "order" o on o.id=q.order_id where q.id=${id}`;
}

export function consentSql(v: Viewer, order: string, id: string, beta?: boolean) {
  return sql`with consent as (
    update milestone_agreement_version a set decision='accepted',decided_at=statement_timestamp(),decided_by=${v.userId}
    from ${parties} join order_quote q on q.order_id=o.id
    where o.id=${order} and a.id=${id} and a.order_id=o.id and a.quote_id=q.id and q.id=a.id
      and a.decision is null and a.revision=1 and o.status='quoted' and q.accepted_at is null
      and q.superseded_at is null and (q.expires_at is null or q.expires_at>statement_timestamp())
      and ${participant(v,"client")} and ${eligible(beta)}
      and not exists(select from payment_record where order_id=o.id)
    returning a.order_id,a.id,a.decided_at)
    insert into message(id,order_id,sender_user_id,is_system_event,event_type,event_data,created_at)
      select ${newId("msg")},order_id,${v.userId},true,'quote_accepted',
        jsonb_build_object('actor','client','agreement',id),decided_at from consent returning id`;
}

// A transfer locks the terms even if subsequently voided. Do not let a proposal
// prepared before a payment, start or newer agreement change that work later.
function mutable(schedule: SQL) {
  return sql`jsonb_array_length(${schedule})=jsonb_array_length(a.stages) and ${schedule}<>a.stages
    and not exists(select from milestone_balance b where b.order_id=o.id
      and (b.allocated or b.phase<>'waiting') and b.terms is distinct from ${schedule}->(b.position-1))`;
}
export function changeSql(v: Viewer, order: string, x: Exclude<Command, { position: number }>, beta?: boolean) {
  const active = sql`${parties} join milestone_agreement_version a on a.order_id=o.id and a.decision='accepted'`;
  const current = sql`o.id=${order} and a.id=${x.agreement} and
    not exists(select from milestone_agreement_version newer where newer.order_id=o.id
      and newer.decision='accepted' and newer.revision>a.revision)`;
  if (x.action === "refund") {
    return sql`insert into milestone_refund(id,order_id,amount_cents,reason,recorded_by)
      select ${x.request},o.id,${x.amountCents},${x.reason},seller.id from ${active}
      where ${current} and ${participant(v,"creator")} and o.status='cancelled'
        and ${x.amountCents}::int+coalesce((select sum(amount_cents) from milestone_refund where order_id=o.id),0)<=o.amount_paid_cents
      on conflict do nothing returning id`;
  }
  const open = sql`${current} and o.status in ('accepted','in_progress')`;
  if (x.action === "propose") {
    const terms = sql`${JSON.stringify(x.stages)}::jsonb`;
    return sql`insert into milestone_agreement_version(id,order_id,quote_id,revision,base_id,stages,total_cents,deposit_cents,currency,proposed_by)
      select ${newId("mil")},o.id,a.quote_id,
        (select max(revision)+1 from milestone_agreement_version where quote_id=a.quote_id),
        a.id,${terms},${total(x.stages)},a.deposit_cents,a.currency,seller.id from ${active}
      where ${open} and ${participant(v,"creator")} and ${eligible(beta)} and ${noPending(order)}
        and a.deposit_cents<=${total(x.stages)} and ${mutable(terms)}
      on conflict do nothing returning id`;
  }
  return sql`update milestone_agreement_version candidate
    set decision=${x.action === "accept" ? "accepted" : x.action === "withdraw" ? "withdrawn" : "declined"},
      decided_by=${v.userId},decided_at=statement_timestamp()
    from ${active} where ${open} and ${participant(v, x.action === "withdraw" ? "creator" : "client")}
      and candidate.order_id=o.id and candidate.id=${x.proposal} and candidate.base_id=a.id and candidate.decision is null
      ${x.action === "accept" ? sql`and ${eligible(beta)} and ${noPending(order)} and ${mutable(sql`candidate.stages`)}` : sql``}
    returning candidate.id`;
}
