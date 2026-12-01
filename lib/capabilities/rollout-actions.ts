"use server";
import { revalidatePath } from "next/cache";
import { sql } from "drizzle-orm";
import { requireAdmin } from "@/lib/auth-guard";
import { getDb } from "@/lib/db";
import { newId } from "@/lib/db/id";
import { RolloutInput } from "./rollout-policy";
import { rolloutMutationSql } from "./rollout-sql";

export async function updateRollout(input: unknown) {
  const session = await requireAdmin();
  const parsed = RolloutInput.safeParse(input);
  if (!parsed.success) return { ok: false, error: "invalid" } as const;
  const v = parsed.data;
  const db = getDb();
  if (v.capability === "hide_badge" && (v.kind === "release" ? v.status !== "paused" : v.cohort !== "revoked")) {
    const ready = await db.execute(sql`select 1 where to_regclass('public.shop_credit_preference') is not null`);
    if (!ready.rows.length) return { ok: false, error: "credit_store" } as const;
  }
  const rows = await db.execute<{ version: number }>(rolloutMutationSql(v, session.user.id, newId("audit")));
  if (!rows.rows.length) return { ok: false, error: "conflict" } as const;
  revalidatePath("/admin/rollouts");
  if (v.capability === "themes" || v.capability === "hide_badge") {
    revalidatePath("/settings");
    revalidatePath("/(public)/[handle]", v.capability === "themes" ? "layout" : "page");
  } else {
    revalidatePath(v.capability === "crm" ? "/clients" : "/analytics", "layout");
  }
  return { ok: true, version: rows.rows[0].version } as const;
}
