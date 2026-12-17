import { z } from "zod";
import { isOrderCode } from "@/lib/orders/code";

export const MAX_STAGES = 8;
export const MAX_STAGE_FILES = 100;
export const MAX_QUOTE = 50_000_000;
const amount = z.number().int().positive().max(MAX_QUOTE).multipleOf(100);
const text = (max: number) => z.string().trim().min(1).max(max);
export const Schedule = z.array(z.strictObject({
  label: text(120), amountCents: amount, scope: text(600), criteria: text(600),
  day: z.number().int().min(1).max(365), revisions: z.number().int().min(0).max(20),
})).min(2).max(MAX_STAGES).refine(rows => rows.every((row, i) => !i || row.day > rows[i-1].day)
  && total(rows) <= MAX_QUOTE);
export type Stage = z.infer<typeof Schedule>[number];
export function total(rows: { amountCents: number }[]) {
  return rows.reduce((sum, row) => sum + row.amountCents, 0);
}

export const transitions = {
  start: { from: "waiting", to: "working", by: "creator" },
  submit: { from: "working", to: "review", by: "creator" },
  recall: { from: "review", to: "working", by: "creator" },
  revise: { from: "review", to: "working", by: "client" },
  approve: { from: "review", to: "approved", by: "client" },
  release: { from: "approved", to: "released", by: "creator" },
} as const;
export type Step = keyof typeof transitions;
export type Phase = (typeof transitions)[Step]["from" | "to"];
const common = { code: z.string().refine(isOrderCode), agreement: text(64) };
const stage = { ...common, position: z.number().int().min(1).max(MAX_STAGES), version: z.number().int().nonnegative().max(2147483646) };
export const Command = z.discriminatedUnion("action", [
  z.strictObject({ ...stage, action: z.enum(["start", "recall", "release"]) }),
  z.strictObject({ ...stage, action: z.literal("submit"), preview: text(64), delivery: text(64), files: z.array(text(64)).min(1).max(MAX_STAGE_FILES) }),
  z.strictObject({ ...stage, action: z.literal("revise"), reason: text(500) }),
  z.strictObject({ ...stage, action: z.literal("approve"), preview: text(64) }),
  z.strictObject({ ...common, action: z.literal("propose"), stages: Schedule }),
  z.strictObject({ ...common, action: z.enum(["accept", "decline", "withdraw"]), proposal: text(64) }),
  z.strictObject({ ...common, action: z.literal("refund"), amountCents: amount, reason: text(300), request: z.uuid() }),
]);
export type Command = z.infer<typeof Command>;
export type Move = Extract<Command, { position: number }>;
export type Version = { id: string; revision: number; stages: Stage[]; accepted: string | null };
export type Progress = {
  position: number; phase: Phase; version: number; used: number; paid: number; locked: boolean;
  preview: string | null; delivery: string | null; due: string | null; overdue: boolean;
};
export type Allocation = { position: number; amountCents: number };
export type Agreement = {
  current: Version; history: Version[]; proposal: Version | null; progress: Progress[];
  editable: boolean; pending: boolean; latest: string | null;
  allocations: Record<string, Allocation[]>;
  refunds: { amountCents: number; reason: string; at: string }[];
};

/** Suggest only the deposit or the next approved shortfall. Never add the deposit twice. */
export function dueForStages(plan: Agreement, deposit: number, paid: number) {
  if (paid < deposit) return deposit - paid;
  for (const [i, row] of plan.progress.entries()) {
    const gap = plan.current.stages[i].amountCents - row.paid;
    if (gap > 0) return ["approved", "released"].includes(row.phase) ? gap : 0;
  }
  return 0;
}

export function milestonePanels(plan: Agreement | null, order: {
  depositCents: number; amountPaidCents: number; totalCents: number; deliveries: {id:string;mediaIds:string[]}[];
}) {
  if (!plan) return null;
  const active = plan.progress.find(p=>p.phase!=="released");
  const paid = order.amountPaidCents===order.totalCents;
  const target = order.amountPaidCents < order.depositCents ? 0
    : plan.progress.find((p,i)=>p.paid < plan.current.stages[i].amountCents)?.position;
  const working = active?.phase==="working";
  const key = `${plan.current.id}:${active?.position}:${active?.version}`;
  const locked: string[] = [];
  const labels: Record<string,string> = {};
  for (const row of plan.progress) {
    if (row.phase !== "released") continue;
    const stage = plan.current.stages[row.position-1];
    const files = order.deliveries.find(d=>d.id===row.delivery)?.mediaIds ?? [];
    for (const id of files) labels[id] = `${row.position}. ${stage.label}`;
    if (row.paid < stage.amountCents || (!paid && row.position===plan.progress.length)) locked.push(...files);
  }
  return {
    key,
    payment: { agreement:plan.current.id, target, due:dueForStages(plan,order.depositCents,order.amountPaidCents) },
    delivery: { key, working, interim:!!active && active.position<plan.progress.length, locked, labels },
    preview: { key, working, preview:active?.preview },
    actions: { pending:plan.pending, paid },
  };
}
