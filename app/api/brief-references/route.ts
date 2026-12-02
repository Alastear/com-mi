import { createHash } from "node:crypto";
import { z } from "zod";
import { getDb } from "@/lib/db";
import { newId } from "@/lib/db/id";
import { siteUrl } from "@/lib/site";
import { rateLimit, LIMITS } from "@/lib/rate-limit";
import { putPrivateReference } from "@/lib/storage/r2";
import { MAX_IMAGE_BYTES, referenceName, type ReferenceError, type ReferenceFile } from "@/lib/references/rules";
import { normalizeReference, readImageBody } from "@/lib/references/image";
import { acceptsReferences, referenceKey, referenceViewer } from "@/lib/references/server";
import { finishSql, lockBuyerSql, reserveSql } from "@/lib/references/sql";

export const maxDuration = 30;
const headers = { "Cache-Control": "private, no-store" };
const fail = (error: ReferenceError, status: number) => Response.json({ error }, { status, headers });
const metadata = z.object({ serviceId: z.string().min(1).max(80), requestId: z.uuid(), filename: z.string().min(1).max(200) });

export async function POST(request: Request) {
  // Compare with the configured public origin; Next can normalize the request host
  // (e.g. 127.0.0.1 to localhost), and a reverse proxy may use an internal hostname.
  if (request.headers.get("origin") !== new URL(siteUrl()).origin) return fail("unavailable",403);
  const v = await referenceViewer();
  if (!v) return fail("signIn",401);
  let filename: string;
  try { filename = decodeURIComponent(request.headers.get("x-reference-name") ?? ""); } catch { return fail("invalidImage",400); }
  const input = metadata.safeParse({ filename, serviceId: request.headers.get("x-reference-service"), requestId: request.headers.get("x-reference-request") });
  if (!input.success || request.headers.get("content-type") !== "image/webp") return fail("invalidImage",400);
  if (Number(request.headers.get("content-length")) > MAX_IMAGE_BYTES) return fail("tooLarge",413);
  const { serviceId, requestId } = input.data;
  if (!await acceptsReferences(serviceId,v)) return fail("unavailable",403);
  const rule = LIMITS.referenceUpload;
  if (!(await rateLimit(`reference:${v.userId}`,rule.limit,rule.windowSeconds)).ok) return fail("rate",429);
  let pixels: Buffer;
  try { pixels = await normalizeReference(await readImageBody(request.body)); }
  catch (err) { return err instanceof RangeError ? fail("tooLarge",413) : fail("invalidImage",422); }
  const f = { id: newId("ref"), serviceId, requestId, filename: referenceName(filename), bytes: pixels.length,
    digest: createHash("sha256").update(pixels).digest("hex") };
  const db = getDb();
  try {
    const [, reserved] = await db.batch([db.execute(lockBuyerSql(v.userId)),
      db.execute<ReferenceFile & { error: ReferenceError | null; ready: boolean }>(reserveSql(v,f))]);
    const row = reserved.rows[0];
    if (row.error) return fail(row.error,409);
    const {id, filename, bytes} = row;
    if (!row.ready) {
      await putPrivateReference(referenceKey(id),pixels);
      if (!(await db.execute(finishSql(id,serviceId,v))).rows.length) return fail("changed",409);
    }
    return Response.json({ file: {id,filename,bytes} }, {headers});
  } catch { return fail("retry",503); }
}
