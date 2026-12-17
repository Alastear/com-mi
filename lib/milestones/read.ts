import { sql } from "drizzle-orm";
import { eligible, noPending, parties } from "./access";
import { latest } from "./work";
import type { Agreement, Stage } from "./rules";

export type View = { enabled: boolean; draft: Stage[] | null; plan: Agreement | null };

export function viewSql(order: string, viewer: string, quote?: string) {
  const version = sql`jsonb_build_object('id',a.id,'revision',a.revision,'stages',a.stages,'accepted',a.decided_at)`;
  const due = sql`o.deposit_met_at+(b.terms->>'day')::int*interval '24 hours'`;
  return sql`select access.enabled,
    (select a.stages from milestone_agreement_version a where a.order_id=o.id and a.id=${quote ?? null} and a.revision=1) as draft,
    case when current_plan.id is not null then jsonb_build_object(
      'current',current_plan.snapshot,'editable',access.enabled,'pending',not ${noPending(order)},
      'proposal',(select ${version} from milestone_agreement_version a where a.order_id=o.id
        and a.base_id=current_plan.id and a.decision is null),
      'history',coalesce((select jsonb_agg(${version} order by a.revision desc) from milestone_agreement_version a
        where a.order_id=o.id and a.decision='accepted' and a.id<>current_plan.id),'[]'),
      'latest',(select ${latest} from milestone_balance b where b.order_id=o.id and b.phase='working'),
      'progress',(select jsonb_agg(jsonb_build_object('position',b.position,'phase',b.phase,'version',b.version,
        'used',b.used,'paid',b.paid,'locked',b.allocated or b.phase<>'waiting',
        'preview',b.preview,'delivery',b.delivery_id,'due',${due},
        'overdue',coalesce(b.phase<>'released' and ${due}<statement_timestamp(),false)) order by b.position)
         from milestone_balance b where b.order_id=o.id),
      'allocations',coalesce((select jsonb_object_agg(payment_id,parts) from (
        select payment_id,jsonb_agg(jsonb_build_object('position',position,'amountCents',amount_cents) order by position) as parts
        from payment_allocation where order_id=o.id group by payment_id
      ) receipts),'{}'),
      'refunds',coalesce((select jsonb_agg(jsonb_build_object('amountCents',amount_cents,'reason',reason,'at',recorded_at)
        order by recorded_at) from milestone_refund where order_id=o.id),'[]')
    ) end as plan
    from ${parties}
    cross join lateral (select ${eligible()} and buyer.suspended_at is null and seller.id<>buyer.id as enabled) access
    left join lateral (select a.id,${version} as snapshot from milestone_agreement_version a
      where a.order_id=o.id and a.decision='accepted' order by a.revision desc limit 1) current_plan on true
    where o.id=${order} and ${viewer} in (buyer.id,seller.id)`;
}
