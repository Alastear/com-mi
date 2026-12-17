import { reconcileAuctions } from "@/lib/auctions/server";
import { auctionsReady } from "@/lib/auctions/store";
import { authorizedCron } from "@/lib/cron/auth";

export const maxDuration = 60;
const headers = { "Cache-Control": "private, no-store" };

export async function GET(request: Request) {
  if (request.method !== "GET" || !authorizedCron(request)) return new Response(null, { status: 404, headers });
  const params = new URL(request.url).searchParams;
  if (params.size && (params.size !== 1 || params.get("dry") !== "1"))
    return Response.json({ error: "bad_scope" }, { status: 400, headers });
  try {
    if (!await auctionsReady()) return Response.json({ error: "store_unavailable" }, { status: 503, headers });
    const report = await reconcileAuctions(params.has("dry"));
    return Response.json(report, { status: report.failed ? 503 : 200, headers });
  } catch {
    return Response.json({ error: "worker_interrupted" }, { status: 503, headers });
  }
}
