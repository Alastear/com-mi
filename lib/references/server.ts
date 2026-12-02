import "server-only";
import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db";
import { getSession } from "@/lib/auth-guard";
import { deleteObjects } from "@/lib/storage/r2";
import { ReferenceId, type ReferenceFile } from "./rules";
import { admittingService, draftFilesSql, storeReadySql, sweepSql, type Viewer } from "./sql";

export async function referenceViewer(): Promise<Viewer | null> {
  const s = await getSession();
  return s ? { userId: s.user.id, sessionId: s.session.id } : null;
}
export async function referenceStoreReady() {
  return (await getDb().execute<{ready: boolean}>(storeReadySql)).rows[0]?.ready === true;
}
export function referenceKey(id: string) {
  return `brief-references/${ReferenceId.parse(id)}.webp`;
}
export async function acceptsReferences(serviceId: string, v: Viewer | null) {
  if (!await referenceStoreReady()) return false;
  return (await getDb().execute<{allowed: boolean}>(sql`select ${admittingService(serviceId,v)} as allowed`)).rows[0].allowed;
}
export type ReferenceIntake = { enabled: boolean; files: ReferenceFile[] };
export async function referenceIntake(serviceId: string): Promise<ReferenceIntake> {
  const v = await referenceViewer(), enabled = await acceptsReferences(serviceId, v);
  const files = enabled && v ? (await getDb().execute<ReferenceFile>(draftFilesSql(serviceId,v))).rows : [];
  return { enabled, files };
}

/** Claim the rows first. Failed private deletions keep their receipts and quota for the next run.
 * Never infer ownership by listing a bucket, or pass a key from an upload/client into deletion. */
export async function sweepReferences(dryRun: boolean) {
  if (!await referenceStoreReady()) return 0;
  const db = getDb();
  const { rows } = await db.execute<{id: string}>(sweepSql(dryRun));
  if (!dryRun && rows.length) {
    await deleteObjects("private", rows.map(r => referenceKey(r.id)));
    await db.execute(sql`delete from order_reference where retired_at is not null and id in
      (${sql.join(rows.map(r => sql`${r.id}`),sql`, `)})`);
  }
  return rows.length;
}
