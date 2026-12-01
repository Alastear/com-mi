import { z } from "zod";
import type { Dictionary } from "@/lib/i18n/dictionaries";

export const LEGACY_VERSION = "legacy-v1";
export const PRESETS = ["general", "illustration", "emote"] as const;
export const KINDS = ["short", "long", "single", "multi", "url"] as const;
export const MAX_FIELDS = 20, MAX_OPTIONS = 20, MAX_ANSWER_CHARS = 16_000;
const builtIns = ["detail", "character", "mood", "avoid", "usage", "expressions", "reference"] as const;
const idSchema = z.union([z.enum(builtIns), z.string().regex(/^f_[a-z0-9-]{1,36}$/)]);
const optionSchema = z.strictObject({ id: z.string().regex(/^o_[a-z0-9-]{1,36}$/), label: z.string().trim().max(100) });
const draftField = z.strictObject({
  id: idSchema, kind: z.enum(KINDS), label: z.string().trim().max(120), help: z.string().trim().max(400),
  required: z.boolean(), options: z.array(optionSchema).max(MAX_OPTIONS),
}).refine(f => new Set(f.options.map(o => o.id)).size === f.options.length, { path: ["options"] });
export const FieldSchema = draftField.refine(f => !f.id.startsWith("f_") || !!f.label, { path: ["label"] })
  .refine(f => isChoice(f) ? f.options.length >= 2 && f.options.every(o => !!o.label) &&
    new Set(f.options.map(o => o.label)).size === f.options.length : f.options.length === 0, { path: ["options"] });
export const DraftSchema = z.strictObject({
  preset: z.enum(PRESETS), fields: z.array(draftField).min(1).max(MAX_FIELDS),
}).refine(f => new Set(f.fields.map(x => x.id)).size === f.fields.length)
  .refine(f => new TextEncoder().encode(JSON.stringify(f)).length <= 65_536);
export const FormSchema = DraftSchema.refine(f => f.fields.every(field => FieldSchema.safeParse(field).success));
export type BriefForm = z.infer<typeof FormSchema>;
export type BriefField = BriefForm["fields"][number];
export type PublicBrief = { versionId: string; fields: BriefField[] };
export type Answers = Record<string, string | string[]>;
export type FieldIssue = "required" | "invalidChoice" | "invalidUrl" | "tooLong" | "invalidAnswer";

export function isChoice(f: { kind: string }) { return f.kind === "multi" || f.kind === "single"; }
function field(id: string, kind: BriefField["kind"], required = false): BriefField {
  return { id, kind, required, label: "", help: "", options: [] };
}
export function presetForm(preset: BriefForm["preset"]): BriefForm {
  const detail = field("detail", "long", true);
  const fields = preset === "general" ? [detail, field("usage", "short"), field("avoid", "short")] :
    preset === "emote" ? [detail, field("expressions", "long", true), field("usage", "short"), field("reference", "url")] :
      [detail, field("character", "short", true), field("mood", "short"), field("reference", "url"), field("avoid", "short")];
  return { preset, fields };
}
/** Preset-only shops may rename questions, but cannot change structure, types or validation. */
export function isPresetForm(form: BriefForm) {
  const preset = presetForm(form.preset);
  return preset.fields.length === form.fields.length && preset.fields.every((p, i) => {
    const f = form.fields[i];
    return p.id === f.id && p.kind === f.kind && p.required === f.required && !f.help && !f.options.length;
  });
}
export function fieldLabel(f: BriefField, t: Dictionary) {
  if (f.label) return f.label;
  switch (f.id) {
    case "detail": case "character": case "mood": case "avoid": return t.brief[f.id];
    case "usage": case "expressions": case "reference": return t.forms[f.id];
    default: return "";
  }
}
export function publicBrief(versionId: string, fields: BriefField[], t: Dictionary): PublicBrief {
  return { versionId, fields: fields.map(f => ({ ...f, label: fieldLabel(f, t) })) };
}
export function legacyBrief(t: Dictionary) {
  return publicBrief(LEGACY_VERSION, [field("detail", "long", true), ...["character", "mood", "avoid"].map(id => field(id, "short"))], t);
}
export function maxAnswer(f: BriefField, versionId: string) {
  return versionId === LEGACY_VERSION || f.kind === "long" ? 4000 : f.kind === "url" ? 2048 : 500;
}

export const WireAnswers = z.array(z.object({
  key: idSchema, value: z.union([z.string().max(4000), z.array(z.string().max(40)).max(MAX_OPTIONS)]),
})).max(MAX_FIELDS);
export function answerEntries(values: Answers) {
  return Object.entries(values).filter(([, v]) => typeof v === "string" ? !!v.trim() : v.length > 0)
    .map(([key, value]) => ({ key, value }));
}
export function displayAnswer(f: BriefField, value: string | string[]): string | string[] {
  const label = (id: string) => f.options.find(o => o.id === id)?.label ?? id;
  return Array.isArray(value) ? value.map(label) : f.kind === "single" ? label(value) : value.trim();
}
/** Both the inline feedback and order writer use the service's published fields, never submitted labels. */
export function validateAnswers(form: PublicBrief, entries: z.infer<typeof WireAnswers>) {
  const issues: Record<string, FieldIssue> = {};
  const rows: { key: string; label: string; value: string | string[] }[] = [];
  const byId = new Map(entries.map(e => [e.key, e.value]));
  if (byId.size !== entries.length || entries.some(a => !form.fields.some(f => f.id === a.key))) issues._form = "invalidAnswer";
  const total = entries.reduce((n, {value}) => n + (typeof value === "string" ? value.length : value.join("").length), 0);
  for (const f of form.fields) {
    const v = byId.get(f.id);
    if (v !== undefined && (f.kind === "multi") !== Array.isArray(v)) {
      issues[f.id] = isChoice(f) ? "invalidChoice" : "invalidAnswer";
      continue;
    }
    if (v === undefined || (typeof v === "string" ? !v.trim() : !v.length)) {
      if (f.required) issues[f.id] = "required";
      continue;
    }
    if (isChoice(f)) {
      const ids = Array.isArray(v) ? v : [v];
      if (new Set(ids).size !== ids.length || ids.some(id => !f.options.some(o => o.id === id))) issues[f.id] = "invalidChoice";
    } else if (typeof v !== "string") issues[f.id] = "invalidAnswer";
    else if (v.length > maxAnswer(f, form.versionId)) issues[f.id] = "tooLong";
    else if (f.kind === "url") {
      try {
        const url = new URL(v.trim());
        if (!["https:", "http:"].includes(url.protocol) || !url.hostname || url.username || url.password) issues[f.id] = "invalidUrl";
      } catch { issues[f.id] = "invalidUrl"; }
    }
    if (!issues[f.id]) rows.push({ key: f.id, label: f.label, value: displayAnswer(f, v) });
  }
  if (total > MAX_ANSWER_CHARS) issues._form = "tooLong";
  return { valid: Object.keys(issues).length === 0, issues, rows };
}

export function checkSubmission(shown: PublicBrief, versionId: string, entries: z.infer<typeof WireAnswers>) {
  if (shown.versionId !== versionId) return { ok: false, error: "brief_changed", brief: shown } as const;
  const checked = validateAnswers(shown, entries);
  return checked.valid ? { ok: true, rows: checked.rows } as const : { ok: false, error: "brief_invalid", issues: checked.issues } as const;
}

/** Keep answers by stable ID only. Removed or incompatible responses remain available to copy, not to submit. */
export function reconcileBrief(old: PublicBrief, next: PublicBrief, values: Answers) {
  const kept: Answers = {};
  const changes: { kind: "added" | "removed" | "changed" | "moved"; label: string; previous?: string | string[] }[] = [];
  for (const [i, f] of old.fields.entries()) {
    const j = next.fields.findIndex(n => n.id === f.id), n = next.fields[j], v = values[f.id];
    if (n && v !== undefined) {
      if (n.kind === f.kind && isChoice(n)) {
        const choices = new Set(n.options.map(o => o.id));
        if (Array.isArray(v)) kept[n.id] = v.filter(x => choices.has(x));
        else if (choices.has(v)) kept[n.id] = v;
      } else if (!isChoice(f) && !isChoice(n) && typeof v === "string") kept[n.id] = v;
    }
    const kind = !n ? "removed" : f.kind !== n.kind || f.label !== n.label || f.help !== n.help || f.required !== n.required || maxAnswer(f, old.versionId) !== maxAnswer(n, next.versionId) ||
      JSON.stringify(f.options) !== JSON.stringify(n.options) ? "changed" : i !== j ? "moved" : null;
    if (kind) changes.push({ kind, label: n?.label ?? f.label,
      ...(v === undefined || JSON.stringify(kept[f.id]) === JSON.stringify(v) ? {} : { previous: displayAnswer(f, v) }) });
  }
  for (const n of next.fields) if (!old.fields.some(f => f.id === n.id)) changes.push({ kind: "added", label: n.label });
  return { kept, changes };
}
