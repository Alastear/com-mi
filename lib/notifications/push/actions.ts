"use server";

import { randomBytes } from "node:crypto";
import { revalidatePath } from "next/cache";
import { cookies } from "next/headers";
import { z } from "zod";
import { requireCreator } from "@/lib/auth-guard";
import { ownerCapabilityAccess } from "@/lib/capabilities/server";
import { getDb } from "@/lib/db";
import { LIMITS, rateLimit } from "@/lib/rate-limit";
import type { Viewer } from "../outbox/access";
import { outboxMode } from "../outbox/policy";
import { outboxReady } from "../outbox/server";
import { DEVICE_COOKIE, DEVICE_ID, deviceId, sessionTag } from "./device";
import { sendPush } from "./provider";
import { pushReady } from "./server";
import { completePushSql, subscribeSql, testPushSql, unsubscribeSql } from "./sql";
import { pushConfig, sealPush, type Target } from "./target";

const operation = z.union([
  z.strictObject({ kind: z.literal("subscribe"), shop: z.string().min(1).max(150), subscription: z.unknown() }),
  z.strictObject({ kind: z.enum(["test", "remove"]), id: z.string().regex(DEVICE_ID) }),
]);

async function change(v: Viewer, op: z.infer<typeof operation>) {
  if (!await pushReady()) return "changed";
  const db = getDb(), jar = await cookies();
  const bound = deviceId(jar.get(DEVICE_COOKIE)?.value);
  if (op.kind === "remove") {
    if (!(await db.execute(unsubscribeSql(v, op.id))).rows.length) return "changed";
    if (op.id === bound) jar.delete(DEVICE_COOKIE);
    return "removed";
  }
  const config = pushConfig(), mode = outboxMode();
  if (!config || !mode || !await outboxReady()) return "changed";
  const access = await ownerCapabilityAccess(v.userId, ["web_push"]);
  if (!access?.decisions.get("web_push")?.allowed || access.scope.isDemo) return "changed";
  const { limit, windowSeconds } = op.kind === "test" ? LIMITS.pushTest : LIMITS.pushSubscribe;
  if (!(await rateLimit(`push-${op.kind}:${v.userId}`, limit, windowSeconds)).ok) return "limited";
  if (op.kind === "subscribe") {
    if (op.shop !== access.scope.creatorPageId) return "changed";
    const token = sessionTag(v.sessionId) + randomBytes(20).toString("hex");
    const target = sealPush(config, v, op.shop, deviceId(token)!, op.subscription);
    if (!target) return "invalid";
    const [lock, clean, insert] = subscribeSql(v, mode, target);
    const [, , result] = await db.batch([db.execute(lock), db.execute(clean), db.execute(insert)]);
    if (!result.rows.length) return "changed";
    jar.set(DEVICE_COOKIE, token, {
      httpOnly: true, path: "/", sameSite: "lax", secure: process.env.APP_ENV !== "development", maxAge: 31_536_000,
    });
    return "enabled";
  }
  if (bound !== op.id) return "changed";
  const [target] = (await db.execute<Target>(testPushSql(v, op.id, mode))).rows;
  if (!target) return "changed";
  const result = await sendPush(config, target, "test", 1);
  if (!(await db.execute(completePushSql(target, result))).rows.length) return "changed";
  if (result.status === "simulated" || result.status === "sent") return result.status;
  if (result.status === "suppressed") return "expired";
  return "code" in result && result.code === "rate_limited" ? "limited" : "failed";
}

export async function updatePush(expectedSession: string, input: unknown) {
  const { user, session } = await requireCreator();
  const op = operation.safeParse(input);
  if (expectedSession !== sessionTag(session.id) || !op.success) return "changed" as const;
  try {
    const status = await change({ userId: user.id, sessionId: session.id }, op.data);
    revalidatePath("/settings");
    return status;
  } catch {
    // Subscription URLs and key material must not end up in exception logs or action responses.
    return "failed" as const;
  }
}
