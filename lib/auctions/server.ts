import "server-only";
import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db";
import type { Viewer } from "@/lib/notifications/outbox/access";
import { outboxMode } from "@/lib/notifications/outbox/policy";
import { insertNewOrder, notifyNewOrder } from "@/lib/orders/new-order";
import { eligible, gates, lockRoundSql, unresolved } from "./access";
import { endingSql } from "./notices";
import { detailSql, participationSql, sellerSql, storefrontSql, workSql,
  type Detail, type Participation, type SellerRound, type Summary } from "./read";
import { awardSql, closeWithoutAwardSql, existingAwardSql, type Award } from "./settlement";
import { auctionsReady } from "./store";

export async function publicAuctions(page: string) {
  const mode = outboxMode();
  if (!mode || !await auctionsReady()) return [];
  return (await getDb().execute<Summary>(storefrontSql(page, mode))).rows;
}

export async function auctionDetail(page: string, id: string, viewer: Viewer | null) {
  const mode = outboxMode();
  if (!mode || !await auctionsReady()) return null;
  return (await getDb().execute<Detail>(detailSql(page, id, mode, viewer))).rows[0] ?? null;
}

export async function myAuctions(viewer: Viewer) {
  if (!await auctionsReady()) return [];
  return (await getDb().execute<Participation>(participationSql(viewer, outboxMode()))).rows;
}

export async function auctionStudio(owner: Viewer, page: string) {
  if (!await auctionsReady()) return { enabled: false, rounds: [] };
  const db = getDb();
  const [access, data] = await Promise.all([
    db.execute(sql`select 1 from creator_page p join "user" u on u.id=p.user_id ${gates}
      where u.id=${owner.userId} and p.id=${page} and ${eligible(outboxMode())}`),
    db.execute<SellerRound>(sellerSql(owner, page)),
  ]);
  return { enabled: access.rows.length > 0, rounds: data.rows };
}

async function createAward(award: Award, viewer?: Viewer) {
  const { price, buyer, owner, title } = award;
  const created = await insertNewOrder({
    award, viewer, owner: { id: owner }, clientUserId: buyer, isPublicInQueue: false, service: null,
    page: { id: award.page, currency: award.currency, tos: [...award.terms, award.rights] },
    quote: { subtotalCents: price, addonsCents: 0, totalCents: price, depositCents: price,
      lines: [{ kind: "base", label: title, quantity: 1, unitPriceCents: price, sourceId: award.listing }] },
  });
  if (!created.ok) return null;
  await notifyNewOrder(created, owner, buyer, title, "listing");
  return created.code;
}

export async function takeOffer(id: string, viewer: Viewer) {
  const db = getDb();
  const [award] = (await db.execute<Award>(awardSql(id, viewer))).rows;
  const created = award && await createAward(award, viewer);
  if (created) return created;
  return (await db.execute<{ code: string }>(existingAwardSql(id, viewer))).rows[0]?.code;
}

// A stale worker, a late bid and a page waking from sleep all use the same
// transaction guards. Only server-selected winners enter the order writer.
export async function settleDue(id: string) {
  const db = getDb();
  const due = sql`select 1 from auction a where a.id=${id} and a.ends_at<=statement_timestamp() and ${unresolved}`;
  if (!(await db.execute(due)).rows.length) return;
  const [award] = (await db.execute<Award>(awardSql(id))).rows;
  if (award && await createAward(award)) return;
  const [, closed] = await db.batch([db.execute(lockRoundSql(id)), db.execute(closeWithoutAwardSql(id, outboxMode()))]);
  if (!closed.rows.length && (await db.execute(due)).rows.length) throw new Error("Auction still due");
}

export async function reconcileAuctions(dry: boolean) {
  const db = getDb(), mode = outboxMode();
  const [due, ending] = await Promise.all([false, true].map(reminder => db.execute<{ id: string }>(workSql(10, reminder))));
  const report = { dry, due: due.rows.length, ending: ending.rows.length, failed: 0 };
  if (dry) return report;
  for (const { id } of due.rows) {
    try { await settleDue(id); } catch { report.failed++; }
  }
  if (mode) for (const { id } of ending.rows) {
    try { await db.batch([db.execute(lockRoundSql(id)), db.execute(endingSql(id, mode))]); }
    catch { report.failed++; }
  }
  return report;
}
