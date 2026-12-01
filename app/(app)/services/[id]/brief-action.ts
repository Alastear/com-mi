"use server";

import { z } from "zod";
import { revalidatePath } from "next/cache";
import { requireCreator } from "@/lib/auth-guard";
import { DraftSchema, FormSchema } from "@/lib/briefs/form";
import { mayUseForm } from "@/lib/briefs/policy";
import { briefContext } from "@/lib/briefs/server";
import { writeFormSql } from "@/lib/briefs/sql";
import { getDb } from "@/lib/db";
import { newId } from "@/lib/db/id";
import { serviceHref } from "@/lib/routes";

const Change = z.strictObject({ serviceId: z.string().min(1).max(80), revision: z.number().int().min(0).max(2147483646),
  intent: z.enum(["save", "publish"]), form: DraftSchema });
export async function changeBrief(input: unknown) {
  const { user } = await requireCreator();
  const parsed = Change.safeParse(input);
  if (!parsed.success) return { ok: false, error: "invalid" } as const;
  const { serviceId, revision, intent, form } = parsed.data;
  if (intent === "publish" && !FormSchema.safeParse(form).success) return { ok: false, error: "invalid" } as const;
  const ctx = await briefContext(user.id, undefined, serviceId);
  if (!ctx || !mayUseForm(ctx.access, form)) return { ok: false, error: "denied" } as const;
  const result = await getDb().execute<{ revision: number; slug: string }>(writeFormSql(ctx.guard, revision, form,
    intent === "publish" ? newId("bfv") : null));
  if (!result.rows.length) return { ok: false, error: "conflict" } as const;
  revalidatePath(`/services/${serviceId}`);
  if (intent === "publish" && user.handle) revalidatePath(serviceHref(user.handle, encodeURIComponent(result.rows[0].slug)));
  return { ok: true } as const;
}
