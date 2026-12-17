"use server";

import { revalidatePath } from "next/cache";
import { getSession } from "@/lib/auth-guard";
import { ownerCapabilityAccess } from "@/lib/capabilities/server";
import { getDb } from "@/lib/db";
import { getDictionary } from "@/lib/i18n/dictionaries";
import { getLocale } from "@/lib/i18n/server";
import { lockCapacitySql } from "@/lib/orders/capacity";
import { insertNewOrder, notifyNewOrder } from "@/lib/orders/new-order";
import { LIMITS, rateLimit } from "@/lib/rate-limit";
import { listingHref, shopHref } from "@/lib/routes";
import { lockStorage } from "@/lib/uploads/intent";
import { ChangeStatus, Offer, Purchase } from "./rules";
import { currentOffer, listingsReady, priorOrder, reconcileListings } from "./server";
import { saveSql, stopSql, syncCoversSql } from "./sql";

type Failure = { ok: false; error: "invalid" | "unavailable" | "rate" | "changed" | "full" | "missingNote" };

function refresh(handle: string, id: string) {
  revalidatePath("/listings");
  revalidatePath(shopHref(handle));
  revalidatePath(listingHref(handle, id));
}

export async function manageListing(input: unknown): Promise<Failure | { ok: true }> {
  const session = await getSession();
  if (!session?.user.handle) return { ok: false, error: "unavailable" };
  const parsed = Offer.or(ChangeStatus).safeParse(input);
  if (!parsed.success) return { ok: false, error: "invalid" };
  const v = parsed.data;
  const owner = { userId: session.user.id, sessionId: session.session.id };
  const access = await ownerCapabilityAccess(owner.userId, ["listings"]);
  if (!access?.decisions.get("listings")?.allowed || access.scope.isDemo || !await listingsReady()) {
    return { ok: false, error: "unavailable" };
  }
  const { limit, windowSeconds } = LIMITS.listing;
  if (!(await rateLimit(`listing:${owner.userId}`, limit, windowSeconds)).ok) return { ok: false, error: "rate" };
  const page = access.scope.creatorPageId;
  const db = getDb();
  const [, , result] = await db.batch([
    lockStorage(owner.userId), db.execute(lockCapacitySql(page)),
    db.execute("kind" in v ? saveSql(owner, page, v) : stopSql(owner, page, v)),
    db.execute(syncCoversSql(owner.userId)),
  ]);
  if (!result.rows.length) return { ok: false, error: "changed" };
  refresh(session.user.handle, v.id);
  revalidatePath("/files");
  return { ok: true };
}

export async function purchaseListing(input: unknown): Promise<Failure | { ok: true; code: string }> {
  const session = await getSession();
  const parsed = Purchase.safeParse(input);
  if (!parsed.success) return { ok: false, error: "invalid" };
  if (!session || !await listingsReady()) return { ok: false, error: "unavailable" };
  const x = parsed.data;
  const buyer = { userId: session.user.id, sessionId: session.session.id };
  const recover = () => priorOrder(buyer, x.id, x.request);
  const previous = await recover();
  if (previous) return { ok: true, code: previous };
  const { limit, windowSeconds } = LIMITS.createOrder;
  if (!(await rateLimit(`order:${buyer.userId}`, limit, windowSeconds)).ok) return { ok: false, error: "rate" };
  const offer = await currentOffer(x.id);
  if (!offer || offer.owner === buyer.userId) return { ok: false, error: "unavailable" };
  if (offer.revision !== x.revision || offer.terms !== x.terms) return { ok: false, error: "changed" };
  if (offer.kind === "ych" && !x.note) return { ok: false, error: "missingNote" };
  // Reclaim timed-out inventory even between cron runs. The final insert checks
  // availability again after serializing with every purchase and shop edit.
  await reconcileListings({ listing: x.id, limit: 20 });
  const price = offer.price_cents;
  const t = getDictionary(await getLocale());
  const created = await insertNewOrder({
    owner: { id: offer.owner }, page: { id: offer.page, tos: [...offer.tos, offer.rights], currency: offer.currency },
    clientUserId: buyer.userId, sessionId: buyer.sessionId, service: null,
    listing: { ...x, deliveryDays: offer.delivery_days }, isPublicInQueue: false,
    quote: { subtotalCents: price, addonsCents: 0, depositCents: price, totalCents: price,
      lines: [{ kind: "base", label: offer.title, unitPriceCents: price, quantity: 1, sourceId: offer.id }] },
    answers: x.note ? [{ key: "listing_note", label: t.sale.note, value: x.note }] : [],
  });
  if (!created.ok) {
    const code = await recover();
    if (code) return { ok: true, code };
    return { ok: false, error: created.error === "creator_full" || created.error === "seat_lost" ? "full" : "changed" };
  }
  await notifyNewOrder(created, offer.owner, buyer.userId, offer.title, "listing");
  refresh(offer.handle, offer.id);
  revalidatePath("/my/requests");
  revalidatePath("/orders");
  revalidatePath("/dashboard");
  return { ok: true, code: created.code };
}
