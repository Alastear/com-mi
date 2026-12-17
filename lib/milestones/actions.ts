"use server";

import { and, eq, or } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { getSession } from "@/lib/auth-guard";
import { getDb, schema } from "@/lib/db";
import { outboxMode } from "@/lib/notifications/outbox/policy";
import { lockOrder } from "@/lib/orders/lock";
import { Command } from "./rules";
import { milestoneLimit, milestonesReady } from "./store";
import { commandSql } from "./work";

export async function updateMilestone(input: unknown) {
  const parsed = Command.safeParse(input);
  const session = await getSession();
  if (!session || !parsed.success || !await milestonesReady()) return "invalid";
  const x = parsed.data, db = getDb();
  const v = { userId: session.user.id, sessionId: session.session.id };
  if (!await milestoneLimit(v.userId)) return "limited";
  const [order] = await db.select({ id: schema.order.id }).from(schema.order)
    .innerJoin(schema.creatorPage, eq(schema.creatorPage.id, schema.order.creatorPageId))
    .where(and(eq(schema.order.code, x.code), or(eq(schema.creatorPage.userId, v.userId), eq(schema.order.clientUserId, v.userId))));
  if (!order) return "invalid";
  const [, result] = await db.batch([lockOrder(order.id), db.execute(commandSql(v, order.id, x, outboxMode()))]);
  if (!result.rows.length) return "changed";
  revalidatePath(`/orders/${x.code}`);
  revalidatePath(`/my/requests/${x.code}`);
  revalidatePath("/orders");
  revalidatePath("/my/requests");
  revalidatePath("/dashboard");
  return "ok";
}
