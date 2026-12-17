import "server-only";
import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db";
import { active, recipients, type Viewer } from "../outbox/access";
import { outboxMode } from "../outbox/policy";
import { canEnroll, outboxReady } from "../outbox/server";
import { discordStore } from "./access";
import { discordViewSql, type DiscordView } from "./sql";
import { discordConfig } from "./target";

export async function discordReady() {
  return (await getDb().execute<{ ready: boolean }>(sql`select ${discordStore} as ready`)).rows[0]?.ready === true;
}

export async function canEnrollDiscord(shopId?: string) {
  if (!discordConfig() || !await canEnroll() || !await discordReady()) return false;
  if (!shopId) return true;
  const result = await getDb().execute(sql`select 1 from creator_page p ${recipients}
    where p.id=${shopId} and ${active(outboxMode())}`);
  return result.rows.length > 0;
}

export async function discordSettings(v: Viewer) {
  if (!await discordReady()) return null;
  const mode = discordConfig() && await outboxReady() ? outboxMode() : null;
  const [view] = (await getDb().execute<DiscordView>(discordViewSql(v, mode))).rows;
  return view ? { ...view, sandbox: mode === "sandbox" } : null;
}
