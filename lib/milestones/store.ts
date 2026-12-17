import "server-only";
import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db";
import type { Viewer } from "@/lib/notifications/outbox/access";
import { LIMITS, rateLimit } from "@/lib/rate-limit";
import { member, readySql, staged } from "./access";
import { viewSql, type View } from "./read";
import { fileWindow, type FileContext } from "./work";

export async function milestonesReady() {
  return (await getDb().execute<{ ready: boolean }>(readySql)).rows[0]?.ready === true;
}

export async function milestoneView(order: string, viewer: string, quote?: string): Promise<View> {
  const [{ready, signed}] = (await getDb().execute<{ready:boolean; signed:boolean}>(
    sql`select r.ready, ${staged(order)} as signed from (${readySql}) r`,
  )).rows;
  if (!ready && (signed || quote?.startsWith("mil_"))) throw new Error("Milestone storage unavailable");
  if (!ready) return { enabled: false, draft: null, plan: null };
  const view = (await getDb().execute<View>(viewSql(order, viewer, quote))).rows[0];
  if ((signed && !view?.plan) || (quote?.startsWith("mil_") && !view?.draft)) throw new Error("Missing milestone agreement");
  // Legacy orders can lack a buyer (e.g. unclaimed invitations).
  return view ?? { enabled: false, draft: null, plan: null };
}

export async function isStaged(order: string) {
  return (await getDb().execute<{ staged: boolean }>(sql`select ${staged(order)} as staged`)).rows[0].staged;
}

export async function uploadGuard(order: string, kind: string, v: Viewer, context: FileContext) {
  if (!await isStaged(order)) {
    return sql`${kind !== "milestone" && !("stageKey" in context && context.stageKey)} and not ${staged(order)}`;
  }
  return await milestonesReady() ? sql`${member(order,v,"creator")} and ${fileWindow(order,kind,context)}` : sql`false`;
}

export async function milestoneLimit(userId: string) {
  const limit = LIMITS.milestone;
  return (await rateLimit(`mil:${userId}`, limit.limit, limit.windowSeconds)).ok;
}
