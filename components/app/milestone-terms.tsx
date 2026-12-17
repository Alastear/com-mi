"use client";

import { useState } from "react";
import { Plus, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { formatMoney } from "@/lib/format";
import { useLocale } from "@/lib/i18n/client";
import { parseBaht, toBahtInput } from "@/lib/payments/money";
import { MAX_STAGES, Schedule, type Progress, type Stage } from "@/lib/milestones/rules";

function blankStage(day: number) {
  return { label: "", scope: "", criteria: "", day: String(day), revisions: "1", amount: "" };
}

// Keep the raw input while editing. Stripping punctuation or resetting the field
// mid-keystroke can silently turn a fractional price into a valid, different one.
export function useStageEditor(initial?: Stage[] | null) {
  const [rows, onChange] = useState(() => initial?.map(({ day, revisions, amountCents, ...text }) => ({
    ...text, day: String(day), revisions: String(revisions), amount: toBahtInput(amountCents),
  })) ?? [blankStage(3), blankStage(7)]);
  const stages = rows.map(({ amount, day, revisions, ...text }) => ({
    ...text,
    amountCents: parseBaht(amount) ?? 0,
    day: /^\d{1,3}$/.test(day) ? Number(day) : 0,
    revisions: /^\d{1,2}$/.test(revisions) ? Number(revisions) : -1,
  }));
  return { rows, onChange, stages, valid: Schedule.safeParse(stages).success };
}

export function StageEditor({ editor, currency, progress }: {
  editor: ReturnType<typeof useStageEditor>; currency: string; progress?: Progress[];
}) {
  const { t } = useLocale(), m = t.mil;
  const { rows, onChange, stages, valid } = editor;
  return <div className="space-y-3 text-sm">
    <p className="text-muted-foreground">{m.schedule} {m.deposit}</p>
    {rows.map((row,i) => {
      function patch(change: Partial<typeof row>) {
        onChange(rows.map((r,j) => i===j ? {...r,...change} : r));
      }
      const stage = stages[i];
      return <fieldset key={i} disabled={progress?.[i]?.locked} className="min-w-0 space-y-3 rounded-xl border bg-background/40 p-3 disabled:opacity-70">
        <legend className="px-1 font-medium">{m.stage} {i+1}</legend>
        <div className="flex items-end gap-2">
          <label className="min-w-0 flex-1 space-y-1">{m.name}
            <Input value={row.label} maxLength={120} onChange={e=>patch({label:e.target.value})} />
          </label>
          {!progress && rows.length>2 && <Button type="button" variant="ghost" size="icon" aria-label={`${t.common.delete} ${m.stage} ${i+1}`}
            onClick={()=>onChange(rows.filter((_,j)=>i!==j))}><X /></Button>}
        </div>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
          <label className="col-span-2 space-y-1 sm:col-span-1">{m.amount} ({currency})
            <Input inputMode="numeric" value={row.amount} aria-invalid={!!row.amount && !stage.amountCents}
              onChange={e=>patch({amount:e.target.value})} />
          </label>
          <label className="space-y-1">{m.day}
            <Input inputMode="numeric" value={row.day}
              aria-invalid={stage.day <= (stages[i-1]?.day ?? 0) || stage.day > 365}
              onChange={e=>patch({day:e.target.value})} />
          </label>
          <label className="space-y-1">{m.revisions}
            <Input inputMode="numeric" value={row.revisions} aria-invalid={stage.revisions < 0 || stage.revisions > 20}
              onChange={e=>patch({revisions:e.target.value})} onFocus={e=>e.target.select()} />
          </label>
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          {(["scope","criteria"] as const).map(key=><label key={key} className="space-y-1">{m[key]}
            <Textarea rows={2} maxLength={600} value={row[key]} onChange={e=>patch({[key]:e.target.value})} />
          </label>)}
        </div>
      </fieldset>;
    })}
    {!progress && rows.length<MAX_STAGES && <Button variant="outline" type="button"
      onClick={()=>onChange([...rows,blankStage(Math.min(365,stages[rows.length-1].day+1))])}><Plus />{m.add}</Button>}
    {!valid && <p className="text-muted-foreground">{m.valid}</p>}
  </div>;
}

export function StageTerms({ stage, currency, position }: { stage:Stage; currency:string; position:number }) {
  const { t,locale } = useLocale(), m = t.mil;
  return <div className="space-y-1.5 text-sm [overflow-wrap:anywhere]">
    <div className="flex flex-wrap items-baseline justify-between gap-x-3 font-semibold">
      <span>{position}. {stage.label}</span><span className="tabular">{formatMoney(stage.amountCents,currency,locale)}</span>
    </div>
    <p className="text-muted-foreground">{m.day} {stage.day} · {m.revisions}: {stage.revisions}</p>
    <p className="whitespace-pre-wrap"><span className="text-muted-foreground">{m.scope}: </span>{stage.scope}</p>
    <p className="whitespace-pre-wrap"><span className="text-muted-foreground">{m.criteria}: </span>{stage.criteria}</p>
  </div>;
}

export function ScheduleTerms({ rows, currency }: { rows: Stage[]; currency:string }) {
  const { t:{mil:m} } = useLocale();
  return <div className="space-y-3 text-sm">
    <p className="text-muted-foreground">{m.schedule} {m.deposit}</p>
    {rows.map((row,i)=><div key={i} className="rounded-xl border bg-background/40 p-3">
      <StageTerms position={i+1} stage={row} currency={currency} />
    </div>)}
    <p>{m.rules}</p>
  </div>;
}
