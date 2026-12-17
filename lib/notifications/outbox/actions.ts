"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireAdmin, requireCreator } from "@/lib/auth-guard";
import { getDb } from "@/lib/db";
import { waitlistReady } from "@/lib/waitlist/server";
import { DELIVERY_ID, MAX_REQUEUES, outboxMode } from "./policy";
import { outboxReady, wakeDelivery } from "./server";
import { requeueSql, savePreferenceSql, type Preferences } from "./sql";

const input = z.object({
  in_app: z.boolean(), email: z.boolean(), version: z.int().min(0).max(2147483646),
}).strict();

export async function saveRequestAlerts(expectedOwner: string, value: unknown) {
  const { user, session } = await requireCreator();
  const parsed = input.safeParse(value);
  const mode = outboxMode();
  if (user.id !== expectedOwner || !parsed.success || !mode || !await outboxReady()) return null;
  const [saved] = (await getDb().execute<Preferences>(
    savePreferenceSql({ userId: user.id, sessionId: session.id }, mode, parsed.data),
  )).rows;
  revalidatePath("/settings");
  return saved ?? null;
}

export async function retryRequestEmail(id: string, generation: number) {
  const { user, session } = await requireAdmin();
  const mode = outboxMode();
  if (!mode || !z.string().regex(DELIVERY_ID).safeParse(id).success
    || !z.int().min(0).max(MAX_REQUEUES - 1).safeParse(generation).success || !await outboxReady()) return false;
  const result = await getDb().execute(requeueSql({ userId: user.id, sessionId: session.id }, mode, id, generation, await waitlistReady()));
  if (!result.rows.length) return false;
  wakeDelivery(id);
  revalidatePath("/admin/notifications");
  return true;
}
