"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireCreator, requireSession } from "@/lib/auth-guard";
import { ownerCapabilityAccess } from "@/lib/capabilities/server";
import { getDb } from "@/lib/db";
import { newId } from "@/lib/db/id";
import { outboxMode } from "@/lib/notifications/outbox/policy";
import { lockCapacitySql } from "@/lib/orders/capacity";
import { auctionCapacityReady } from "@/lib/auctions/store";
import { LIMITS, rateLimit } from "@/lib/rate-limit";
import { CONSENT_VERSION } from "./access";
import { confirmationCode } from "./delivery";
import { refill, waitlistReady, wakeIssued } from "./server";
import { closeSql, confirmEmailSql, issueSql, joinSql, openSql, withdrawSql, type Issued } from "./sql";

const id = z.string().min(1).max(150);
const entry = z.string().regex(/^wle_[0-9A-HJKMNP-TV-Z]{22}$/);
const opening = z.string().regex(/^wop_[0-9A-HJKMNP-TV-Z]{22}$/);
const clientAction = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("join"), shop: id, service: id, email: z.boolean(), consent: z.literal(CONSENT_VERSION) }),
  z.strictObject({ kind: z.literal("confirm"), shop: id, entry, code: z.string().regex(/^\d{8}$/) }),
  z.strictObject({ kind: z.enum(["leave", "mute"]), shop: id, entry }),
]);
const studioAction = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("open"), shop: id, service: id, previous: opening.nullable(),
    capacity: z.int().min(1).max(20), hours: z.literal([24, 48, 72]) }),
  z.strictObject({ kind: z.enum(["close", "refill"]), shop: id, service: id, opening }),
]);

function refresh() {
  revalidatePath("/shop");
  revalidatePath("/my/requests");
  revalidatePath("/(public)/[handle]/s/[slug]", "page");
}

async function allowed(user: string, key: "waitlistJoin" | "waitlistConfirm" | "waitlistRound") {
  const { limit, windowSeconds } = LIMITS[key];
  return (await rateLimit(`${key}:${user}`, limit, windowSeconds)).ok;
}

export async function changeWaitlist(expectedUser: string, input: unknown) {
  const { user, session } = await requireSession();
  const parsed = clientAction.safeParse(input);
  if (user.id !== expectedUser || !parsed.success || !await waitlistReady()) return "changed" as const;
  const op = parsed.data, v = { userId: user.id, sessionId: session.id };
  const mode = outboxMode(), db = getDb();
  const lock = db.execute(lockCapacitySql(op.shop));
  if (op.kind === "join") {
    if (!mode) return "changed" as const;
    if (!await allowed(user.id, "waitlistJoin")) return "limited" as const;
    const [, joined] = await db.batch([lock, db.execute<Issued>(joinSql(v, op, op.email, mode))]);
    wakeIssued(joined.rows);
    refresh();
    return joined.rows.length ? "joined" as const : "changed" as const;
  }
  if (op.kind === "confirm") {
    if (!await allowed(user.id, "waitlistConfirm")) return "limited" as const;
    if (!mode || confirmationCode(op.entry, mode) !== op.code) return "incorrect" as const;
    const [, result] = await db.batch([lock, db.execute(confirmEmailSql(v, op.shop, op.entry, mode))]);
    refresh();
    return result.rows.length ? "confirmed" as const : "changed" as const;
  }
  const [, result] = await db.batch([lock, db.execute<{ opening: string | null }>(
    withdrawSql(v, op.shop, op.entry, op.kind === "leave"),
  )]);
  const released = result.rows[0]?.opening;
  // Withdrawal has committed. A failed refill is recoverable by the scheduler.
  if (released && mode) wakeIssued(await refill(op.shop, released, mode).catch(() => []));
  refresh();
  if (!result.rows.length) return "changed" as const;
  return op.kind === "leave" ? "left" as const : "muted" as const;
}

export async function changeOpening(input: unknown) {
  const { user, session } = await requireCreator();
  const parsed = studioAction.safeParse(input);
  if (!parsed.success || !await waitlistReady()) return "changed" as const;
  const op = parsed.data, v = { userId: user.id, sessionId: session.id };
  const db = getDb(), mode = outboxMode();
  const lock = db.execute(lockCapacitySql(op.shop));
  if (op.kind === "close") {
    const [, closed] = await db.batch([lock, db.execute(closeSql(v, op))]);
    refresh();
    return closed.rows.length ? "closed" as const : "changed" as const;
  }
  const access = await ownerCapabilityAccess(user.id, ["waitlist"], op.shop);
  if (!mode || !access?.decisions.get("waitlist")?.allowed || access.scope.isDemo) return "changed" as const;
  if (!await allowed(user.id, "waitlistRound")) return "limited" as const;
  if (op.kind === "open") {
    const round = { ...op, opening: newId("wop") };
    const auctions = await auctionCapacityReady();
    const [, opened, sent] = await db.batch([lock, db.execute(openSql(v, round, mode, auctions)),
      db.execute<Issued>(issueSql(op.shop, round.opening, mode, v, undefined, auctions))]);
    wakeIssued(sent.rows);
    refresh();
    return opened.rows.length ? "opened" as const : "changed" as const;
  }
  const sent = await refill(op.shop, op.opening, mode, v);
  wakeIssued(sent);
  refresh();
  return sent.length ? "refilled" as const : "unchanged" as const;
}
