import "server-only";
import { getDb } from "@/lib/db";
import type { Viewer } from "@/lib/notifications/outbox/access";
import { lockOrder } from "@/lib/orders/lock";
import { contractSql, dueSql, expireSql, previousSql, publicSql, storeSql, type Listing, type PublicOffer } from "./sql";

export async function listingsReady() {
  return (await getDb().execute<{ ready: boolean }>(storeSql)).rows[0]?.ready === true;
}

export async function publicListings(page: string) {
  if (!await listingsReady()) return [];
  return (await getDb().execute<Listing>(publicSql({ page }))).rows;
}

export async function currentOffer(id: string) {
  return (await getDb().execute<PublicOffer>(publicSql({ id }))).rows[0] ?? null;
}

export async function priorOrder(buyer: Viewer, id: string, request?: string) {
  return (await getDb().execute<{ code: string }>(previousSql(buyer, id, request))).rows[0]?.code;
}

export type Contract = Pick<Listing, "kind" | "title" | "description" | "rights" | "delivery_days"> & {
  url: string | null; slot: number; expires: string; remaining: number; pending: boolean; elapsed: boolean; awaiting: boolean;
  shopTerms: string[];
};

/** Never hide an existing contract because the artist or pilot stopped selling. */
export async function orderContract(order: { id: string; tosSnapshot: string[]; items: { sourceId: string | null }[] }, viewer: string): Promise<Contract | null> {
  if (!order.items.some(i => i.sourceId?.startsWith("lst_"))) return null;
  const [contract] = (await getDb().execute<Omit<Contract, "shopTerms">>(contractSql(order.id, viewer))).rows;
  // Checkout appends the license to the shop terms. Display it once under Usage rights.
  return contract ? { ...contract, shopTerms: order.tosSnapshot.slice(0, -1) } : null;
}

export async function reconcileListings(opts: {
  limit: number; codes?: readonly string[] | null; listing?: string; page?: string; dryRun?: boolean;
}) {
  const db = getDb();
  const { rows } = await db.execute<{ id: string; code: string }>(dueSql(opts.limit, opts.codes, opts.listing, opts.page));
  const expired: string[] = [], skipped: string[] = [];
  for (const row of rows) {
    if (opts.dryRun) { expired.push(row.code); continue; }
    const [, result] = await db.batch([lockOrder(row.id), db.execute(expireSql(row.id))]);
    (result.rows.length ? expired : skipped).push(row.code);
  }
  return { expired, skipped };
}
