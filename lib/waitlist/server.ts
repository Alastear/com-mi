import "server-only";
import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db";
import { active, recipients, type Viewer } from "@/lib/notifications/outbox/access";
import { outboxMode, type Mode } from "@/lib/notifications/outbox/policy";
import { canEnroll, wakeDelivery } from "@/lib/notifications/outbox/server";
import { lockCapacitySql } from "@/lib/orders/capacity";
import { auctionCapacityReady } from "@/lib/auctions/store";
import { access, readySql, recipients as waitlistRecipients } from "./access";
import { clientSql, studioSql, type ClientRow, type StudioRow } from "./read";
import { expireSql, issueSql, refillableSql, type Issued, type Menu } from "./sql";

export async function waitlistReady() {
  return (await getDb().execute<{ ready: boolean }>(readySql)).rows[0]?.ready === true;
}

export async function canEnrollWaitlist(shop?: string) {
  if (!await canEnroll() || !await waitlistReady()) return false;
  return !shop || (await getDb().execute(sql`select 1 from creator_page p ${recipients}
    where p.id=${shop} and ${active(outboxMode())}`)).rows.length > 0;
}

export async function publicWaitlist(shop: string) {
  if (!await waitlistReady()) return null;
  const [row] = (await getDb().execute<{ enabled: boolean }>(sql`select coalesce(${access(outboxMode())}, false) as enabled
    from creator_page p ${waitlistRecipients} where p.id=${shop} and p.is_published
      and p.status='waitlist' and dc.creator_page_id is not null`)).rows;
  return row ?? null;
}

export async function clientWaitlist(v: Viewer | null, menu?: Menu) {
  if (!await waitlistReady()) return [];
  return (await getDb().execute<ClientRow>(clientSql(v, outboxMode(), menu))).rows;
}

export async function studioWaitlist(v: Viewer) {
  if (!await waitlistReady()) return [];
  return (await getDb().execute<StudioRow>(studioSql(v, outboxMode(), await auctionCapacityReady()))).rows;
}

export function wakeIssued(receipts: Issued[]) {
  for (const row of receipts) if (row.queued) wakeDelivery(row.queued);
}

export async function refill(shop: string, opening: string, mode: Mode, owner?: Viewer) {
  const db = getDb();
  const [, , result] = await db.batch([
    db.execute(lockCapacitySql(shop)),
    db.execute(expireSql(shop, opening)),
    db.execute<Issued>(issueSql(shop, opening, mode, owner, undefined, await auctionCapacityReady())),
  ]);
  return result.rows;
}

export async function refillWaitlists(mode: Mode) {
  if (!await waitlistReady()) return;
  const { rows } = await getDb().execute<{ shop: string; opening: string }>(refillableSql(mode, await auctionCapacityReady()));
  for (const row of rows) await refill(row.shop, row.opening, mode);
}
