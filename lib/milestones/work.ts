import { sql } from "drizzle-orm";
import { newId } from "@/lib/db/id";
import { live, type Viewer } from "@/lib/notifications/outbox/access";
import type { Mode } from "@/lib/notifications/outbox/policy";
import { changeSql } from "./agreement";
import { noPending, participant, parties } from "./access";
import { transitions, type Command, type Move } from "./rules";

export const latest = sql`(select f.id from media f where f.order_id=b.order_id and f.kind='wip'
  and f.access='private' and f.status='linked' and f.is_watermarked and f.owner_user_id=p.user_id and f.created_at>=b.started_at
  order by f.created_at desc,f.id desc limit 1)`;

function moveSql(v: Viewer, order: string, x: Move) {
  const transition = transitions[x.action];
  const submit = x.action === "submit";
  const delivery = submit ? sql`${x.delivery}` : sql`b.delivery_id`;
  const files = submit ? sql`${JSON.stringify(x.files)}::jsonb` : sql`b.files`;
  const exactFiles = sql`exists(select from delivery d where d.order_id=o.id and d.id=${delivery}
    and d.released_at is null and d.media_ids=${files} and jsonb_array_length(d.media_ids)>0
    and (select count(*) from media f where f.id in (select jsonb_array_elements_text(d.media_ids))
      and f.owner_user_id=p.user_id and f.order_id=o.id and f.access='private' and f.status='linked'
      and f.kind=case when b.last_stage then 'final' else 'milestone' end)=jsonb_array_length(d.media_ids))`;
  const rule = {
    start: sql`true`,
    // A loose file must be attached or discarded before the review freezes
    // this round. Otherwise "prepare" could include it in a later milestone.
    submit: sql`${latest}=${submit ? x.preview : null} and ${exactFiles}
      and not exists(select from media loose where loose.order_id=o.id and loose.kind in ('milestone','final')
        and not exists(select from delivery d where d.order_id=o.id and d.media_ids ? loose.id))`,
    approve: sql`b.preview=${x.action === "approve" ? x.preview : null} and ${latest}=b.preview and ${exactFiles}`,
    revise: sql`b.used<(b.terms->>'revisions')::int`,
    recall: sql`true`,
    release: sql`b.approved_at is not null and b.paid=b.amount and ${exactFiles}
      and (not b.last_stage or (o.approved_preview_id=b.preview and o.total_cents>0 and o.amount_paid_cents=o.total_cents))`,
  }[x.action];
  const edit = transition.to === "working" ? sql`started_at=statement_timestamp(),preview=null,delivery_id=null,files=null,`
    : submit ? sql`preview=${x.preview},delivery_id=${delivery},files=${files},`
    : x.action === "approve" ? sql`approved_at=statement_timestamp(),` : sql``;
  return sql`update order_milestone m set ${edit} phase=${transition.to},version=m.version+1,
      used=m.used+${x.action === "revise" ? 1 : 0}::int
    from ${parties} join milestone_balance b on b.order_id=o.id
    where o.id=${order} and o.status in ('accepted','in_progress') and ${participant(v,transition.by)}
      and b.agreement_id=${x.agreement} and b.position=${x.position} and b.order_id=m.order_id and m.position=b.position
      and m.version=${x.version} and m.phase=${transition.from} and ${rule}
      and o.amount_paid_cents>=o.deposit_cents and ${noPending(order)}
      and o.amount_paid_cents=(select sum(paid) from milestone_balance where order_id=o.id)
      and not exists(select from milestone_balance prev where prev.order_id=o.id and prev.position<b.position
        and (prev.phase<>'released' or prev.paid<>prev.amount))
    returning b.agreement_id as id`;
}

/** Changes, timeline, bell and the unique REL receipt commit as a unit. The
 * parent lock serializes the event counter, including concurrent decisions. */
export function commandSql(v: Viewer, order: string, x: Command, mode: Mode | null) {
  const stage = "position" in x;
  const write = stage ? moveSql(v, order, x) : changeSql(v, order, x);
  const by = stage ? transitions[x.action].by : ["accept","decline"].includes(x.action) ? "client" : "creator";
  const data = { actor: by, action: x.action, agreement: x.agreement,
    ...(stage && { position: x.position, version: x.version + 1 }),
    ...("preview" in x && { preview: x.preview }), ...("reason" in x && { reason: x.reason }),
    ...(x.action === "refund" && { amount: x.amountCents }) };
  return sql`with changed as (${write}), history as (
    insert into message(id,order_id,sender_user_id,is_system_event,event_type,event_data,created_at)
      select ${newId("msg")},${order},${v.userId},true,'milestone',${JSON.stringify(data)}::jsonb ||
        jsonb_build_object('subject',id),statement_timestamp() from changed
  ), event as (
    insert into domain_event(id,kind,order_id,version)
      select ${newId("evt")},'milestone',${order},
        (select coalesce(max(version),0)+1 from domain_event where order_id=${order} and kind='milestone')
      from changed returning id,order_id
  ), audience as (
    select e.id as event,o.id,o.code,r.id as recipient,case when r.locale='en' then 'en' else 'th' end as locale
    from event e join "order" o on o.id=e.order_id join creator_page p on p.id=o.creator_page_id
      join "user" r on r.id=${by === "creator" ? sql`o.client_user_id` : sql`p.user_id`}
  ), receipt as (
    insert into notification_delivery(id,event_id,recipient_id,channel,mode,status,locale,accepted_at)
      select ${newId("dlv")},event,recipient,'in_app',${mode ?? "off"},'sent',locale,statement_timestamp() from audience
  )
  insert into notification(id,user_id,actor_user_id,type,data,url,entity_type,entity_id,created_at)
    select ${newId("ntf")},recipient,${v.userId},'milestone',jsonb_build_object('code',code),
      ${by === "creator" ? "/my/requests/" : "/orders/"}||code||'#milestones','order',id,statement_timestamp()
    from audience returning id`;
}

// File kind is assigned by the upload intent. A source file (final) can never
// become an intermediate delivery by supplying a different stage or media ID.
export type FileContext = { stageKey?: string } | { intent: string };

export function fileWindow(order: string, kind: string, context: FileContext) {
  return sql`exists(select from milestone_balance b where b.order_id=${order} and b.phase='working'
    ${"intent" in context ? sql`and exists(select from upload_intent i where i.id=${context.intent} and i.order_id=b.order_id
      and i.kind=${kind} and i.created_at>=b.started_at)` :
      sql`and concat(b.agreement_id,':',b.position,':',b.version)=${context.stageKey ?? null}`}
    and (${kind}='wip' or ${kind}=case when b.last_stage then 'final' else 'milestone' end))`;
}

/** Last gate before returning a signed URL. Shares the void/release order lock. */
export function issuanceSql(v: Viewer, order: string, dlv: string, media: string, until: string) {
  return sql`insert into delivery_issuance(id,delivery_id,media_id,user_id,valid_until)
    select ${newId("iss")},d.id,f.id,${v.userId},${until}::timestamptz
    from ${parties} join milestone_balance b on b.order_id=o.id
    join milestone_delivery md on md.order_id=o.id and md.position=b.position and md.delivery_id=b.delivery_id
    join delivery d on d.id=md.delivery_id and d.order_id=o.id
    join media f on f.order_id=o.id and f.owner_user_id=p.user_id
    where o.id=${order} and ${live(v)} and ${v.userId} in (seller.id,buyer.id)
      and p.suspended_at is null and seller.suspended_at is null and buyer.suspended_at is null
      and b.phase='released' and b.approved_at is not null and b.paid=b.amount and d.released_at is not null
      and f.id=${media} and f.access='private' and f.status='linked' and d.id=${dlv} and d.media_ids=b.files and d.media_ids ? f.id
      and ((not b.last_stage and f.kind='milestone') or
        (b.last_stage and f.kind='final' and o.total_cents>0 and o.amount_paid_cents=o.total_cents
          and not exists(select from milestone_balance where order_id=o.id and (paid<>amount or phase<>'released'))))
    returning id`;
}
