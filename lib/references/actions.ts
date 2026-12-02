"use server";

import { getDb } from "@/lib/db";
import { newId } from "@/lib/db/id";
import { rateLimit, LIMITS } from "@/lib/rate-limit";
import { z } from "zod";
import { ReferenceId } from "./rules";
import { referenceIntake, referenceStoreReady, referenceViewer } from "./server";
import { cancelAttemptSql, discardSql, lockBuyerSql } from "./sql";

export async function reloadReferences(serviceId: string) {
  return typeof serviceId === "string" && serviceId.length <= 80 ? referenceIntake(serviceId) : {enabled:false, files:[]};
}
export async function discardReference(id: string) {
  const v = await referenceViewer();
  if (!v || !ReferenceId.safeParse(id).success || !await referenceStoreReady()) return false;
  return (await getDb().execute(discardSql(id,v))).rows.length === 1;
}
export async function cancelReferenceAttempt(serviceId: string, requestId: string) {
  const v = await referenceViewer();
  if (!v) return "signIn";
  if (!z.string().min(1).max(80).safeParse(serviceId).success || !z.uuid().safeParse(requestId).success) return "changed";
  if (!await referenceStoreReady()) return null;
  const gate = LIMITS.referenceUpload;
  if (!(await rateLimit(`reference-cancel:${v.userId}`,gate.limit,gate.windowSeconds)).ok) return "rate";
  const db = getDb();
  await db.batch([db.execute(lockBuyerSql(v.userId)),db.execute(cancelAttemptSql(v,serviceId,requestId,newId("ref")))]);
  return null;
}
