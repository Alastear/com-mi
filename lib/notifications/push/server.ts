import "server-only";
import { cookies } from "next/headers";
import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db";
import { active, recipients, type Viewer } from "../outbox/access";
import { outboxMode } from "../outbox/policy";
import { canEnroll, outboxReady } from "../outbox/server";
import { pushStore } from "./access";
import { DEVICE_COOKIE, deviceId, sessionTag } from "./device";
import { pushViewSql, type DeviceView } from "./sql";
import { pushConfig } from "./target";

export async function pushReady() {
  return (await getDb().execute<{ ready: boolean }>(sql`select ${pushStore} as ready`)).rows[0]?.ready === true;
}

export async function canEnrollPush(shopId?: string) {
  if (!pushConfig() || !await canEnroll() || !await pushReady()) return false;
  if (!shopId) return true;
  return (await getDb().execute(sql`select 1 from creator_page p ${recipients}
    where p.id=${shopId} and ${active(outboxMode())}`)).rows.length > 0;
}

export async function pushSettings(v: Viewer) {
  if (!await pushReady()) return null;
  const config = pushConfig();
  const mode = config && await outboxReady() ? outboxMode() : null;
  const rows = (await getDb().execute<DeviceView>(pushViewSql(v, mode))).rows;
  if (!rows.length) return null;
  const { shop, editable } = rows[0];
  const token = (await cookies()).get(DEVICE_COOKIE)?.value;
  const current = rows.find(row => row.current);
  const session = sessionTag(v.sessionId);
  return {
    shop, session, editable, sandbox: mode === "sandbox", binding: current?.binding ?? null,
    publicKey: editable && config?.mode === "web_push" ? config.vapid.publicKey : null,
    expired: current ? current.id !== deviceId(token) || (editable && current.mode !== config?.mode)
      : !!token && token.startsWith(session),
    devices: rows.flatMap(d => d.id ? [{ id: d.id, current: d.current, platform: d.platform, created: d.created!,
      lastSuccess: d.last_success, error: !!d.error }] : []),
  };
}

export type PushSettings = NonNullable<Awaited<ReturnType<typeof pushSettings>>>;
