"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { ArrowDown, ArrowUp, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { BriefQuestions, BriefSelect } from "@/components/brief-questions";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useDict } from "@/lib/i18n/client";
import { DraftSchema, FieldSchema, FormSchema, KINDS, MAX_FIELDS, MAX_OPTIONS, PRESETS, fieldLabel, isChoice, isPresetForm, presetForm, publicBrief,
  type Answers, type BriefField, type BriefForm } from "@/lib/briefs/form";
import type { readBriefEditor } from "@/lib/briefs/server";
import { changeBrief } from "./brief-action";

type Initial = NonNullable<Awaited<ReturnType<typeof readBriefEditor>>>;
function fresh(prefix: "f" | "o") { return `${prefix}_${crypto.randomUUID()}`; }

export function BriefEditor({ serviceId, initial }: { serviceId: string; initial: Initial }) {
  const dict = useDict(), t = dict.forms, router = useRouter();
  const [form, setForm] = useState(initial.draft);
  const [preset, setPreset] = useState(form.preset);
  const [preview, setPreview] = useState(false);
  const [answers, setAnswers] = useState<Answers>({});
  const [error, setError] = useState<"invalid" | "conflict" | "denied" | "failed" | null>(null);
  const [pending, start] = useTransition();
  const custom = initial.access === "custom", usable = custom || isPresetForm(form);
  const dirty = JSON.stringify(form) !== JSON.stringify(initial.draft);

  function edit(fields: BriefField[]) { setForm({ ...form, fields }); if (error === "invalid") setError(null); }
  function patch(id: string, value: Partial<BriefField>) { edit(form.fields.map(f => f.id === id ? { ...f, ...value } : f)); }
  function move(i: number, dir: number) {
    const fields = [...form.fields]; [fields[i], fields[i+dir]] = [fields[i+dir], fields[i]]; edit(fields);
  }
  function save(intent: "save" | "publish") {
    if (pending) return;
    if (!(intent === "save" ? DraftSchema : FormSchema).safeParse(form).success) { setPreview(false); setError("invalid"); return; }
    start(async () => {
      try {
        const res = await changeBrief({ serviceId, revision: initial.revision, form, intent });
        if (!res.ok) setError(res.error);
        else toast.success(intent === "save" ? t.saved : t.published);
      } catch { setError("failed"); }
    });
  }
  const publication = initial.hasPublished ? initial.matchesPublished ? t.live : t.draftOnly : t.standard;
  return <div className="space-y-4 pt-1">
    <p className="text-sm text-muted-foreground">{t.intro}</p>
    {!custom && <p className="text-sm">{t.presetOnly}</p>}
    <fieldset disabled={pending} className="min-w-0 space-y-4">
      <div className="flex flex-wrap items-end gap-2">
        <div className="space-y-1"><Label htmlFor="brief-preset">{t.preset}</Label>
          <BriefSelect id="brief-preset" value={preset} options={PRESETS.map(value => ({value, label:t.presets[value]}))}
            onChange={v => setPreset(v as BriefForm["preset"])} /></div>
        <Button type="button" variant="outline" onClick={() => { setForm(presetForm(preset)); setAnswers({}); setError(null); }}>{t.usePreset}</Button>
        <Button type="button" variant="outline" aria-pressed={preview} onClick={() => setPreview(!preview)}>{t.preview}</Button>
      </div>
      {preview ? <section aria-label={t.preview} className="space-y-3 rounded-lg border bg-background p-4">
        <h2 className="font-semibold">{t.preview}</h2>
        <BriefQuestions prefix="preview-" form={publicBrief("preview", form.fields, dict)} answers={answers}
          onChange={(id,value) => setAnswers(prev => ({...prev, [id]:value}))} />
      </section> : <div className="space-y-3">{form.fields.map((f,i) => {
        const fieldError = error === "invalid" && !FieldSchema.safeParse(f).success;
        return <fieldset key={f.id} disabled={!usable} className="min-w-0 space-y-2 rounded-lg border p-3">
          <legend className="px-1 text-sm font-semibold">{t.question} {i+1}</legend>
          <Label htmlFor={`label-${f.id}`}>{t.label}</Label>
          <Input id={`label-${f.id}`} maxLength={120} value={f.label} placeholder={fieldLabel({...f,label:""},dict)}
            aria-invalid={fieldError} aria-describedby={fieldError ? `err-${f.id}` : undefined}
            onChange={e => patch(f.id,{label:e.target.value})} />
          {custom && <>
            <div className="flex flex-wrap items-end gap-x-4 gap-y-2">
              <div className="space-y-1"><Label htmlFor={`kind-${f.id}`}>{t.kind}</Label>
                <BriefSelect id={`kind-${f.id}`} value={f.kind} options={KINDS.map(value=>({value,label:t.kinds[value]}))}
                  onChange={value => { const kind=value as BriefField["kind"]; patch(f.id,{kind,options:isChoice({kind}) ?
                    isChoice(f) ? f.options : [1,2].map(()=>({id:fresh("o"),label:""})) : []}); }} /></div>
              <label className="flex min-h-11 items-center gap-2 text-sm"><Checkbox checked={f.required} onCheckedChange={v => patch(f.id,{required:v===true})} />{t.required}</label>
            </div>
            <Label htmlFor={`help-${f.id}`}>{t.help}</Label>
            <Input id={`help-${f.id}`} maxLength={400} value={f.help} onChange={e=>patch(f.id,{help:e.target.value})}/>
            {isChoice(f) && <div className="space-y-2">{f.options.map((o,j) => <div key={o.id} className="flex items-end gap-2">
              <div className="min-w-0 flex-1"><Label htmlFor={o.id}>{t.option} {j+1}</Label>
                <Input id={o.id} value={o.label} maxLength={100}
                  onChange={e=>patch(f.id,{options:f.options.map(item=>item.id===o.id?{...item,label:e.target.value}:item)})} /></div>
              <Button type="button" variant="ghost" size="icon" aria-label={`${t.remove} ${t.option} ${j+1}`}
                onClick={()=>patch(f.id,{options:f.options.filter(item=>item.id!==o.id)})}><Trash2/></Button></div>)}
              <Button type="button" variant="outline" disabled={f.options.length>=MAX_OPTIONS}
                onClick={()=>patch(f.id,{options:[...f.options,{id:fresh("o"),label:""}]})}><Plus/>{t.addOption}</Button></div>}
            <div className="flex flex-wrap gap-1">
              <Button type="button" variant="ghost" size="icon" aria-label={`${t.up} ${t.question} ${i+1}`} disabled={i===0} onClick={()=>move(i,-1)}><ArrowUp/></Button>
              <Button type="button" variant="ghost" size="icon" aria-label={`${t.down} ${t.question} ${i+1}`} disabled={i===form.fields.length-1} onClick={()=>move(i,1)}><ArrowDown/></Button>
              <Button type="button" variant="ghost" size="icon" aria-label={`${t.remove} ${t.question} ${i+1}`} disabled={form.fields.length===1}
                onClick={()=>edit(form.fields.filter(item=>item.id!==f.id))}><Trash2/></Button>
            </div></>}
          {fieldError && <p id={`err-${f.id}`} role="alert" className="text-sm text-destructive">{t.invalidField}</p>}
        </fieldset>;
      })}
        {custom && <Button type="button" variant="outline" disabled={form.fields.length>=MAX_FIELDS}
          onClick={()=>edit([...form.fields,{id:fresh("f"),kind:"short",label:"",help:"",required:false,options:[]}])}><Plus/>{t.add}</Button>}
      </div>}
      <p role="status" className="text-sm text-muted-foreground">{dirty ? t.unsaved : publication}</p>
      {error && <div role="alert" className="space-y-1 text-sm"><p>{error === "invalid" ? t.formLimit : t[error]}</p>
        {(error === "denied" || error === "conflict") && <Button type="button" variant="outline" onClick={()=>router.refresh()}>{t.reload}</Button>}</div>}
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="outline" disabled={!usable || (!dirty && initial.revision>0)} onClick={()=>save("save")}>{t.save}</Button>
        <Button type="button" disabled={!usable || !initial.revision || dirty || initial.matchesPublished} onClick={()=>save("publish")}>{t.publish}</Button>
      </div>
    </fieldset>
  </div>;
}
