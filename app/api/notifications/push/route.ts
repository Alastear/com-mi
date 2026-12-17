import { cookies } from "next/headers";
import { getSession } from "@/lib/auth-guard";
import { getDb } from "@/lib/db";
import { getDictionary } from "@/lib/i18n/dictionaries";
import { DELIVERY_ID } from "@/lib/notifications/outbox/policy";
import { DEVICE_COOKIE, deviceId } from "@/lib/notifications/push/device";
import { pushReady } from "@/lib/notifications/push/server";
import { resolvePushSql } from "@/lib/notifications/push/sql";
import { pushConfig } from "@/lib/notifications/push/target";
import { isOrderCode } from "@/lib/orders/code";

const headers = { "Cache-Control": "private, no-store" };
const unavailable = () => new Response(null, { status: 404, headers });

/** A push is only a wake-up. The receiving session must still own this exact subscription
 * and delivery. Resolve the order code only when the user taps, never on the lock screen. */
export async function GET(request: Request) {
  const receipt = request.headers.get("X-Push-Delivery") ?? "";
  const id = deviceId((await cookies()).get(DEVICE_COOKIE)?.value);
  if (!id || id !== request.headers.get("X-Push-Device") || (receipt !== "test" && !DELIVERY_ID.test(receipt)) ||
      pushConfig()?.mode !== "web_push") return unavailable();
  const viewer = await getSession();
  if (!viewer || !await pushReady()) return unavailable();
  const [row] = (await getDb().execute<{ code: string | null; locale: string }>(resolvePushSql(
    { userId: viewer.user.id, sessionId: viewer.session.id }, id, receipt,
  ))).rows;
  if (!row || (receipt !== "test" && (!row.code || !isOrderCode(row.code)))) return unavailable();
  if (request.headers.get("X-Push-Action") === "open") return Response.json({ code: row.code }, { headers });
  const t = getDictionary(row.locale === "en" ? "en" : "th").push;
  return Response.json({ body: receipt === "test" ? t.testBody : t.body }, { headers });
}
