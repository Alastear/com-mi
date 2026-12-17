"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireCreator } from "@/lib/auth-guard";
import { ownerCapabilityAccess } from "@/lib/capabilities/server";
import { getDb } from "@/lib/db";
import { newId } from "@/lib/db/id";
import { getLocale } from "@/lib/i18n/server";
import { LIMITS, rateLimit } from "@/lib/rate-limit";
import { outboxMode } from "../outbox/policy";
import { outboxReady } from "../outbox/server";
import { sendDiscord } from "./provider";
import { discordReady } from "./server";
import { completeSql, connectSql, disconnectSql, reserveTestSql, toggleSql, type Reserved } from "./sql";
import { discordConfig, sealWebhook } from "./target";

const operation = z.union([
  z.strictObject({ kind: z.literal("connect"), shop: z.string().min(1).max(150), url: z.string().max(256) }),
  z.strictObject({ kind: z.enum(["test", "enable", "disable", "disconnect"]),
    id: z.string().regex(/^dsc_[0-9A-HJKMNP-TV-Z]{22}$/), version: z.int().min(1).max(2147483646) }),
]);

async function change(v: { userId: string; sessionId: string }, op: z.infer<typeof operation>) {
  const db = getDb();
  if (!await discordReady()) return "changed";
  if (op.kind === "disconnect" || op.kind === "disable") {
    const result = await db.execute(op.kind === "disconnect" ? disconnectSql(v, op) : toggleSql(v, op, false, null));
    return result.rows.length ? op.kind : "changed";
  }
  const config = discordConfig(), mode = outboxMode();
  if (!config || !mode || !await outboxReady()) return "changed";
  const access = await ownerCapabilityAccess(v.userId, ["discord"]);
  if (!access?.decisions.get("discord")?.allowed || access.scope.isDemo) return "changed";
  if (op.kind === "connect") {
    if (op.shop !== access.scope.creatorPageId) return "changed";
    const target = sealWebhook(config, v.userId, op.shop, op.url);
    if (!target) return "invalid";
    return (await db.execute(connectSql(v, mode, target))).rows.length ? "connected" : "changed";
  }
  if (op.kind === "enable") {
    return (await db.execute(toggleSql(v, op, true, mode))).rows.length ? "enable" : "changed";
  }
  const { limit, windowSeconds } = LIMITS.discordTest;
  if (!(await rateLimit(`discord-test:${v.userId}`, limit, windowSeconds)).ok) return "limited";
  const locale = await getLocale();
  const [target] = (await db.execute<Reserved>(reserveTestSql(v, op, mode, newId("test")))).rows;
  if (!target) return "busy";
  const result = await sendDiscord(config, target, locale, null, 1);
  if (!(await db.execute(completeSql(target, result))).rows.length) return "changed";
  const { outcome } = result;
  if (outcome.status === "sent" || outcome.status === "simulated") return outcome.status;
  if (outcome.status === "suppressed") return "gone";
  return "code" in outcome && outcome.code === "rate_limited" ? "limited" : "failed";
}

export async function updateDiscord(expectedOwner: string, input: unknown) {
  const { user, session } = await requireCreator();
  const parsed = operation.safeParse(input);
  if (user.id !== expectedOwner || !parsed.success) return "changed" as const;
  try {
    const status = await change({ userId: user.id, sessionId: session.id }, parsed.data);
    revalidatePath("/settings");
    return status;
  } catch {
    // Never serialize provider, database or crypto exceptions into the response or logs.
    return "failed" as const;
  }
}
