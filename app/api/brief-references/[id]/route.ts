import { getDb } from "@/lib/db";
import { attachmentDisposition } from "@/lib/storage/keys";
import { presignPrivateGet } from "@/lib/storage/r2";
import { ReferenceId, type ReferenceFile } from "@/lib/references/rules";
import { downloadFileSql } from "@/lib/references/sql";
import { referenceKey, referenceStoreReady, referenceViewer } from "@/lib/references/server";

const headers = { "Cache-Control": "private, no-store", "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff", "X-Robots-Tag": "noindex, nofollow", Vary: "Cookie" };
export async function GET(_req: Request, ctx: RouteContext<"/api/brief-references/[id]">) {
  const { id } = await ctx.params, v = await referenceViewer();
  const missing = () => new Response(null,{status:404,headers});
  if (!v || !ReferenceId.safeParse(id).success || !await referenceStoreReady()) return missing();
  const [file] = (await getDb().execute<ReferenceFile>(downloadFileSql(id,v))).rows;
  if (!file) return missing();
  try {
    // Keep even the short-lived bearer inside the server: a copied app link stops working on logout.
    const signed = await presignPrivateGet({key:referenceKey(id),filename:"reference.webp",expiresInSeconds:60});
    const r = await fetch(signed,{cache:"no-store",redirect:"error",signal:AbortSignal.timeout(15_000)});
    if (!r.ok || !r.body || r.headers.get("content-type") !== "image/webp" || Number(r.headers.get("content-length")) !== file.bytes) {
      await r.body?.cancel();
      return new Response(null,{status:503,headers});
    }
    return new Response(r.body,{headers:{...headers,"Content-Type":"image/webp","Content-Length":String(file.bytes),
      "Content-Disposition":attachmentDisposition(file.filename)}});
  } catch { return new Response(null,{status:503,headers}); }
}
