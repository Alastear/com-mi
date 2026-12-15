import "server-only";
import type { SQL } from "drizzle-orm";
import { after } from "next/server";
import { getDb } from "@/lib/db";
import { waitForEmailSlot } from "@/lib/email/send";
import { outboxMode, type Mode } from "./policy";
import { sendRequestMail } from "./provider";
import { orderStoreSql, outboxReadySql, preferenceSql, type PreferenceView, type Viewer } from "./sql";
import { runOutbox } from "./worker";

export async function outboxReady() {
  return (await getDb().execute<{ ready: boolean }>(outboxReadySql)).rows[0]?.ready === true;
}

export async function orderOutboxReady(shopId: string) {
  const [store] = (await getDb().execute<{ ready: boolean; enrolled: boolean }>(orderStoreSql(shopId))).rows;
  if (!store.ready && store.enrolled) throw new Error("Notification store unavailable for enrolled shop");
  return store.ready;
}

export async function canEnroll() {
  const mode = outboxMode();
  return !!mode && !!process.env.CRON_SECRET?.trim() && (mode === "sandbox" ||
    !!(process.env.EMAIL_FROM?.trim() && process.env.RESEND_API_KEY?.trim() && process.env.NEXT_PUBLIC_APP_URL?.startsWith("https://")))
    && await outboxReady();
}

export async function requestPreferences(v: Viewer) {
  const mode = outboxMode();
  if (!await outboxReady()) return null;
  const [row] = (await getDb().execute<PreferenceView>(preferenceSql(v, mode))).rows;
  if (!row) return null;
  const { editable, ...value } = row;
  return { editable, value, sandbox: mode === "sandbox" };
}

export function processMail(mode: Mode, only?: string) {
  return runOutbox({
    mode, wait: waitForEmailSlot, send: sendRequestMail,
    query: async <T extends Record<string, unknown>>(statement: SQL) => (await getDb().execute(statement)).rows as T[],
  }, only);
}

export function wakeMail(id: string) {
  const mode = outboxMode();
  if (!mode) return;
  after(async () => {
    try { await processMail(mode, id); }
    catch { console.error("[notification-outbox] wake interrupted; scheduled recovery required"); }
  });
}
