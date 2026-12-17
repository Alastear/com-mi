"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Check, Layers, LockKeyhole } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { formatDate, formatMoney } from "@/lib/format";
import { parseBaht } from "@/lib/payments/money";
import { useLocale } from "@/lib/i18n/client";
import { updateMilestone } from "@/lib/milestones/actions";
import { total, type Agreement, type Command } from "@/lib/milestones/rules";
import type { DeliveryRow } from "@/lib/delivery/rows";
import { ScheduleTerms, StageEditor, StageTerms, useStageEditor } from "./milestone-terms";

export function Milestones({ plan, code, creator, currency, paid, deposit, round, status, hasLoose }: {
  plan: Agreement; code: string; creator: boolean; currency: string; paid: number; deposit: number;
  round: DeliveryRow | null; status: string; hasLoose?: boolean;
}) {
  const { t, locale } = useLocale(), m = t.mil;
  const money = (n:number)=>formatMoney(n,currency,locale);
  const { current, progress, proposal } = plan;
  const active = progress.find(p=>p.phase!=="released");
  const incident = progress.some((p,i)=>p.phase==="released" && p.paid<current.stages[i].amountCents);
  const open = status==="accepted" || status==="in_progress";
  const canAct = open && !incident && !plan.pending && paid>=deposit;
  const [reason,setReason] = useState("");
  const [refund,setRefund] = useState("");
  const [request,setRequest] = useState("");
  const [editing,setEditing] = useState(false);
  const editor = useStageEditor(current.stages);
  const [pending,start] = useTransition();
  const router = useRouter();
  const base = { code, agreement:current.id };
  const refunded = total(plan.refunds);
  const refundCents = parseBaht(refund);

  function run(x: Command) {
    if (["release","approve","accept","refund"].includes(x.action) &&
      !window.confirm(`${m.action[x.action]} · ${x.action==="refund" ? money(x.amountCents) : x.action==="accept" && proposal
        ? money(total(proposal.stages)) : active ? current.stages[active.position-1].label : ""}\n${m.confirm}?`)) return;
    start(async () => {
      const result=await updateMilestone(x);
      if (result==="ok") {
        toast.success(m.event[x.action]);
        setReason(""); setEditing(false); setRefund(""); setRequest("");
      } else toast.error(result==="limited" ? m.limited : m.changed);
      router.refresh();
    });
  }

  function controls(row: Agreement["progress"][number]) {
    const step = { ...base, position:row.position, version:row.version };
    if (!canAct) return null;
    if (row.phase==="waiting" && creator) return <Button disabled={pending} onClick={()=>run({...step,action:"start"})}>{m.action.start}</Button>;
    if (row.phase==="working" && creator) return <>
      <p>{hasLoose ? m.loose : m.prepare}</p>
      <Button disabled={pending || hasLoose || !plan.latest || !round?.files.length}
        onClick={()=>round && plan.latest && run({...step, action:"submit", preview:plan.latest, delivery:round.id, files:round.files.map(f=>f.mediaId)})}>{m.action.submit}</Button>
    </>;
    if (row.phase==="review") {
      if (creator) return <Button variant="outline" disabled={pending} onClick={()=>run({...step,action:"recall"})}>{m.action.recall}</Button>;
      return <>
        <p>{m.review}</p>
        <Button disabled={pending || !row.preview} onClick={()=>row.preview && run({...step,action:"approve",preview:row.preview})}>{m.action.approve}</Button>
        {row.used<current.stages[row.position-1].revisions ? <details>
          <summary className="cursor-pointer py-2 font-medium">{m.action.revise}</summary>
          <label className="block space-y-2">{m.reason}<Textarea maxLength={500} value={reason} onChange={e=>setReason(e.target.value)} /></label>
          <Button className="mt-2" variant="outline" disabled={pending || !reason.trim()} onClick={()=>run({...step,action:"revise",reason})}>{m.action.revise}</Button>
        </details> : <p>{m.exhausted}</p>}
      </>;
    }
    if (row.phase==="approved") {
      if (row.paid<current.stages[row.position-1].amountCents) return <a className="underline" href="#payment">{m.unpaid}</a>;
      if (creator) return <Button disabled={pending} onClick={()=>run({...step,action:"release"})}>{m.action.release}</Button>;
    }
  }

  return <Card id="milestones" className="scroll-mt-24 gap-4 p-4 text-sm [overflow-wrap:anywhere] sm:p-5">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 className="flex items-center gap-2 text-base font-semibold"><Layers className="size-4 text-primary"/>{m.title}</h2>
      <Badge variant="secondary">{m.version} {current.revision}</Badge>
    </div>
    <div className="flex flex-wrap justify-between gap-2 font-medium">
      <span>{status==="cancelled" ? m.cancelled : active ? `${m.stage} ${active.position} / ${progress.length}` : m.completed}</span>
      <span className="tabular">{m.paid} {money(paid)} / {money(total(current.stages))}</span>
    </div>
    <div className="flex gap-1" aria-hidden>{progress.map(p=><div key={p.position}
      className={`h-1.5 flex-1 rounded-full ${p.phase==="released"?"bg-primary":p===active?"bg-primary/45":"bg-muted"}`}/>)}</div>
    <p className="text-muted-foreground">{m.schedule} {m.deposit} {m.rules}</p>
    {incident && <p role="alert" className="rounded-lg border border-warning p-3">{m.incident}</p>}
    {plan.pending && <p role="status">{m.hold}</p>}
    {open && !plan.pending && paid<deposit && <a className="underline" href="#payment">{m.depositDue}</a>}
    {progress.map((row,i)=>{
      const s=current.stages[i], selected=row===active && open, funded=row.paid===s.amountCents;
      return <section key={row.position} className={`space-y-3 rounded-xl border p-3 sm:p-4 ${selected?"border-primary/40 bg-primary/5":"bg-background/30"}`}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Badge variant="secondary">{row.phase==="released" && <Check className="size-3"/>}{m.phase[row.phase]}</Badge>
          <span className="tabular text-xs">{m.paid} {money(row.paid)} {funded && `· ${m.phase.funded}`}</span>
        </div>
        <StageTerms stage={s} position={i+1} currency={currency}/>
        <div className="flex flex-wrap justify-between gap-x-3 text-xs text-muted-foreground">
          <span>{t.order.revisionsUsed} {row.used}/{s.revisions}</span>
          {row.due && <span>{formatDate(row.due,locale)} {row.overdue && open && <strong className="text-destructive">{m.overdue}</strong>}</span>}
        </div>
        {selected && <>
          <div className="flex flex-wrap gap-4 font-medium">
            {row.phase!=="waiting" && <a href="#work-previews" className="underline">{m.preview}</a>}
            {(creator || round) && row.phase!=="waiting" && <a href="#delivery" className="underline">{m.files}</a>}
          </div>
          {round && row.phase!=="waiting" && <p className="text-muted-foreground">{round.files.map(f=>f.filename).join(", ")}</p>}
          {controls(row)}
        </>}
      </section>;
    })}
    {open && proposal ? <div className="space-y-3 rounded-xl border p-3">
      <h3 className="font-semibold">{m.proposal} · {m.version} {proposal.revision}</h3>
      <p>{m.unchanged}</p>
      <ScheduleTerms rows={proposal.stages} currency={currency}/>
      <p>{t.order.total} {money(total(proposal.stages))} · {t.quote.deposit} {money(deposit)}</p>
      <div className="flex flex-wrap gap-2">
        {!creator && <Button disabled={pending || !plan.editable || plan.pending} onClick={()=>run({...base,action:"accept",proposal:proposal.id})}>{m.action.accept}</Button>}
        <Button variant="outline" disabled={pending} onClick={()=>run({...base,action:creator?"withdraw":"decline",proposal:proposal.id})}>{creator?m.action.withdraw:m.action.decline}</Button>
      </div>
    </div> : open && creator && plan.editable && progress.some(p=>!p.locked) && <>
      <Button variant="outline" disabled={pending || plan.pending} onClick={()=>setEditing(!editing)}>{editing?t.common.cancel:m.amend}</Button>
      {editing && <>
        <p className="flex gap-2"><LockKeyhole className="size-4 shrink-0"/>{m.locked}</p>
        <StageEditor editor={editor} progress={progress} currency={currency}/>
        <p>{t.order.total} {money(total(editor.stages))} · {t.quote.deposit} {money(deposit)}</p>
        <Button disabled={pending || plan.pending || total(editor.stages)<deposit || !editor.valid}
          onClick={()=>run({...base,action:"propose",stages:editor.stages})}>{m.action.propose}</Button>
      </>}
    </>}
    {plan.history.length>0 && <details>
      <summary className="cursor-pointer font-medium">{m.history}</summary>
      {plan.history.map(v=><div key={v.id} className="mt-4 space-y-2">
        <p className="font-medium">{m.version} {v.revision} · {v.accepted && formatDate(v.accepted,locale)} · {money(total(v.stages))}</p>
        <ScheduleTerms rows={v.stages} currency={currency}/>
      </div>)}
    </details>}
    {status==="cancelled" && paid>0 && <>
      <p className="font-medium">{m.returned} · {money(refunded)}</p>
      {plan.refunds.map((r,i)=><p key={i}>{formatDate(r.at,locale)} · {money(r.amountCents)} · {r.reason}</p>)}
      {creator && refunded<paid && <>
        <p>{m.record}</p>
        <label>{m.amount} ({currency})<Input value={refund} inputMode="numeric"
          aria-invalid={!!refund && (!refundCents || refundCents>paid-refunded)}
          onChange={e=>{setRefund(e.target.value);setRequest(crypto.randomUUID());}}/></label>
        {refund && !refundCents && <p className="text-sm text-destructive">{t.payment.amountInvalid}</p>}
        <label>{m.reference}<Input maxLength={300} value={reason} onChange={e=>setReason(e.target.value)}/></label>
        <Button disabled={pending || !reason.trim() || !refundCents || refundCents>paid-refunded}
          onClick={()=>refundCents && run({...base,action:"refund",amountCents:refundCents,reason,request})}>{m.action.refund}</Button>
      </>}
    </>}
  </Card>;
}
