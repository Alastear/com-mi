import { authorizedCron } from "@/lib/cron/auth";
import { getDb } from "@/lib/db";
import { BACKLOG_SECONDS, outboxMode } from "@/lib/notifications/outbox/policy";
import { outboxReady, processDeliveries } from "@/lib/notifications/outbox/server";
import { healthSql, type Health } from "@/lib/notifications/outbox/sql";
import { pushReady } from "@/lib/notifications/push/server";
import { purgeExpiredPushSql } from "@/lib/notifications/push/sql";
import { refillWaitlists } from "@/lib/waitlist/server";

export const maxDuration = 60;
const headers = { "Cache-Control": "private, no-store" };

export async function GET(request: Request) {
  if (request.method !== "GET" || !authorizedCron(request)) return new Response(null, { status: 404, headers });
  const mode = outboxMode();
  if (!mode) return new Response(null, { status: 204, headers });
  const params = new URL(request.url).searchParams;
  if (params.size && (params.size !== 1 || params.get("dry") !== "1")) {
    return Response.json({ error: "bad_scope" }, { status: 400, headers });
  }
  try {
    if (!await outboxReady()) return Response.json({ error: "store_unavailable" }, { status: 503, headers });
    const dry = params.has("dry");
    // A failed allocation must not block unrelated order receipts or lease recovery.
    const refillFailed = !dry && await refillWaitlists(mode).then(() => false, () => true);
    const report = dry ? null : await processDeliveries(mode);
    if (!dry && await pushReady()) await getDb().execute(purgeExpiredPushSql(mode));
    const [health] = (await getDb().execute<Health>(healthSql(mode))).rows;
    const alert = refillFailed || health.stale || health.oldest_seconds > BACKLOG_SECONDS || health.dead > 0 || !!report?.lostLease;
    if (alert) console.warn("[notification-outbox] review required", health);
    return Response.json({ dry, report, health, refillFailed }, { status: alert ? 503 : 200, headers });
  } catch {
    return Response.json({ error: "worker_interrupted" }, { status: 503, headers });
  }
}
