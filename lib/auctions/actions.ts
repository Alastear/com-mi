"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getSession } from "@/lib/auth-guard";
import { ownerCapabilityAccess } from "@/lib/capabilities/server";
import { getDb } from "@/lib/db";
import { newId } from "@/lib/db/id";
import { reconcileListings } from "@/lib/listings/server";
import { syncCoversSql } from "@/lib/listings/sql";
import { outboxMode } from "@/lib/notifications/outbox/policy";
import { lockCapacitySql } from "@/lib/orders/capacity";
import { LIMITS, rateLimit } from "@/lib/rate-limit";
import { shopHref } from "@/lib/routes";
import { lockStorage } from "@/lib/uploads/intent";
import { lockRoundSql } from "./access";
import { reportSql } from "./read";
import { AuctionId, BidInput, Manage, Report, type BidResult } from "./rules";
import { settleDue, takeOffer } from "./server";
import { archiveSql, bidSql, cancelSql, priorBidSql, startSql } from "./sql";
import { auctionsReady } from "./store";

function gate(user: string, key: "listing" | "auctionBid" | "auctionReport") {
  const { limit, windowSeconds } = LIMITS[key];
  return rateLimit(`${key}:${user}`, limit, windowSeconds);
}

export async function manageAuction(input: unknown) {
  const parsed = Manage.safeParse(input);
  const session = await getSession();
  if (!parsed.success || !session?.user.handle || !await auctionsReady()) return "unavailable" as const;
  const x = parsed.data;
  const owner = { userId: session.user.id, sessionId: session.session.id };
  const creating = x.action === "open" || x.action === "offer";
  const access = await ownerCapabilityAccess(owner.userId, ["auctions", "listings"], undefined, creating ? "write" : "read_existing");
  if (!access || access.scope.isDemo || !access.decisions.get("auctions")?.allowed || !access.decisions.get("listings")?.allowed)
    return "unavailable" as const;
  if (!(await gate(owner.userId, "listing")).ok) return "rate" as const;
  const db = getDb(), mode = outboxMode(), page = access.scope.creatorPageId;
  // Between lifecycle sweeps, release only a genuinely expired order in this
  // shop. Both payment review and the following sale still have their own locks.
  if (x.revision > 1 && x.action !== "cancel") await reconcileListings({ limit: 1, listing: x.listing, page });
  if (x.action === "archive") {
    const [, , result] = await db.batch([lockStorage(owner.userId), db.execute(lockCapacitySql(page)),
      db.execute(archiveSql(owner, page, x)), db.execute(syncCoversSql(owner.userId))]);
    if (!result.rows.length) return "changed" as const;
    revalidatePath("/files");
  } else {
    const write = x.action === "cancel" ? cancelSql(owner, page, x, mode) :
      mode && startSql(owner, page, x, newId("auc"), mode);
    if (!write) return "unavailable" as const;
    const [, result] = await db.batch([db.execute(lockCapacitySql(page)), db.execute(write)]);
    if (!result.rows.length) return "changed" as const;
  }
  revalidatePath("/listings");
  revalidatePath("/dashboard");
  revalidatePath(shopHref(session.user.handle));
  return "saved" as const;
}

export async function placeBid(input: unknown): Promise<BidResult | "invalid"> {
  const parsed = BidInput.safeParse(input);
  if (!parsed.success) return "invalid";
  const session = await getSession();
  if (!session || !await auctionsReady()) return "unavailable";
  const buyer = { userId: session.user.id, sessionId: session.session.id };
  const db = getDb(), x = parsed.data;
  const recover = async () => (await db.execute<{ result: BidResult }>(priorBidSql(buyer, x))).rows[0]?.result;
  const previous = await recover();
  if (previous) return previous;
  const limit = await gate(buyer.userId, "auctionBid");
  // Record the first refusal. Repeated spam must not lock the shop or grow
  // the immutable ledger without bound after the limit has been reached.
  if (!limit.ok && !limit.firstBlocked) return "rate";
  const [, written] = await db.batch([db.execute(lockRoundSql(x.id)),
    db.execute<{ result: BidResult }>(bidSql(buyer, x, outboxMode(), !limit.ok))]);
  const result = written.rows[0]?.result ?? await recover() ?? "unavailable";
  if (result === "closed") await settleDue(x.id);
  if (result === "accepted") revalidatePath("/my/requests");
  return result;
}

// No caller can pass a winner, price, order code or clock. This is a POST-only
// nudge for a due round; rendering or prefetching a page is always read-only.
export async function finishAuction(input: unknown) {
  const id = AuctionId.safeParse(input);
  if (id.success && await auctionsReady()) await settleDue(id.data);
}

export async function acceptAuctionOffer(input: unknown) {
  const parsed = z.object({ id: AuctionId, agreed: z.literal(true) }).strict().safeParse(input);
  const session = await getSession();
  if (!parsed.success || !session || !await auctionsReady()) return null;
  const code = await takeOffer(parsed.data.id, { userId: session.user.id, sessionId: session.session.id });
  if (code) revalidatePath("/my/requests");
  return code ?? null;
}

export async function reportAuction(input: unknown) {
  const parsed = Report.safeParse(input);
  const session = await getSession();
  if (!parsed.success || !session || !await auctionsReady()) return "unavailable" as const;
  if (!(await gate(session.user.id, "auctionReport")).ok) return "rate" as const;
  const { id, reason } = parsed.data;
  const result = await getDb().execute(reportSql({ userId: session.user.id, sessionId: session.session.id }, id, reason, outboxMode()));
  return result.rows.length ? "reported" as const : "duplicate" as const;
}
