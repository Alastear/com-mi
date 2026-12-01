"use client";

import { Disclosure } from "@/components/disclosure";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { LEGACY_VERSION, maxAnswer, type Answers, type BriefField, type FieldIssue, type PublicBrief } from "@/lib/briefs/form";
import { useDict } from "@/lib/i18n/client";

export function BriefSelect({ id, value, options, onChange, placeholder, describedBy, invalid }: {
  id: string; value: string; options: { value: string; label: string }[]; onChange: (v: string) => void;
  placeholder?: string; describedBy?: string; invalid?: boolean;
}) {
  return <Select value={value} onValueChange={onChange}>
    <SelectTrigger id={id} aria-describedby={describedBy} aria-invalid={invalid} className="w-full sm:w-auto sm:min-w-44">
      <SelectValue placeholder={placeholder} />
    </SelectTrigger>
    <SelectContent>{options.map(o => <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>)}</SelectContent>
  </Select>;
}

export function BriefQuestions({ form, answers, onChange, issues = {}, prefix = "" }: {
  form: PublicBrief; answers: Answers; onChange: (id: string, value: string | string[]) => void;
  issues?: Record<string, FieldIssue>; prefix?: string;
}) {
  const t = useDict();
  function render(f: BriefField) {
    const id = `${prefix}${f.id}`, issue = issues[f.id], val = answers[f.id];
    const desc = [f.help && `${id}-help`, issue && `${id}-error`].filter(Boolean).join(" ") || undefined;
    const attrs = { id, "aria-describedby": desc, "aria-invalid": !!issue, required: f.required, maxLength: maxAnswer(f, form.versionId) };
    const mark = f.required && <span className="ml-1 text-xs font-normal text-muted-foreground"> · {t.forms.required}</span>;
    return <div key={f.id} className="min-w-0 space-y-1.5 [overflow-wrap:anywhere]">
      {f.kind === "multi" ? <fieldset id={id} tabIndex={-1} aria-describedby={desc} aria-invalid={!!issue} className="min-w-0">
        <legend className="mb-1 text-sm font-medium">{f.label}{mark}</legend>
        {f.options.map(o => {
          const checked = Array.isArray(val) ? val : [];
          return <label key={o.id} className="flex min-h-11 cursor-pointer items-center gap-2 text-sm">
            <Checkbox checked={checked.includes(o.id)} onCheckedChange={on => onChange(f.id, on === true ? [...checked, o.id] : checked.filter(x => x !== o.id))} />
            {o.label}</label>;
        })}
      </fieldset> : <>
        <Label htmlFor={id}>{f.label}{mark}</Label>
        {f.kind === "single" ? <BriefSelect id={id} value={typeof val === "string" ? val : ""} onChange={v => onChange(f.id, v === ":none" ? "" : v)}
          describedBy={desc} invalid={!!issue} placeholder={t.forms.choose}
          options={[...(!f.required ? [{ value: ":none", label: t.forms.optional }] : []), ...f.options.map(o => ({value:o.id, label:o.label}))]} /> :
          f.kind === "long" ? <Textarea {...attrs} rows={4} value={typeof val === "string" ? val : ""} onChange={e => onChange(f.id, e.target.value)} /> :
            <Input {...attrs} type={f.kind === "url" ? "url" : "text"} value={typeof val === "string" ? val : ""} onChange={e => onChange(f.id, e.target.value)} />}
      </>}
      {f.help && <p id={`${id}-help`} className="whitespace-pre-wrap text-sm text-muted-foreground">{f.help}</p>}
      {issue && <p role="alert" id={`${id}-error`} className="text-sm text-destructive">{t.forms.issues[issue]}</p>}
    </div>;
  }
  return <div className="space-y-5">
    {form.versionId === LEGACY_VERSION ? <>
      {render(form.fields[0])}
      <Disclosure title={t.studio.extraBrief} open={form.fields.slice(1).some(f => !!answers[f.id] || !!issues[f.id]) || undefined}>
        <div className="space-y-3">{form.fields.slice(1).map(render)}</div>
      </Disclosure></> : form.fields.map(render)}
    {issues._form && <p role="alert" className="text-sm text-destructive">{t.forms.issues[issues._form]}</p>}
  </div>;
}
