/**
 * `pnpm r2:check --target-env <file> --production-env <baseline>` ดู docs/STAGING-SETUP.md
 *
 * ยิงตรงจาก Node ด้วยกุญแจเดียวกับที่แอปใช้ แต่ละข้อพิมพ์ ok / FAIL
 * ใช้ไฟล์ทดสอบใต้ `_healthcheck/` แล้วลบทิ้งเองตอนจบ ไม่แตะไฟล์จริง
 *
 * ข้อที่พังเงียบถ้าตั้งผิด (เห็นจากหน้าจอไม่ได้เลย):
 *   - กุญแจถังสาธารณะเปิดถังส่วนตัวได้ → ไฟล์ส่งมอบหลุดถ้ากุญแจหลุด
 *   - ถังส่วนตัวเปิดตรงได้โดยไม่เซ็น → ไฟล์ส่งมอบหลุดทันที
 *     ⚠️ ข้อนี้ตรวจได้แค่ S3 endpoint (ซึ่งปฏิเสธคำขอไม่เซ็นเสมอ) — **จับ r2.dev ที่ถูกเปิดไม่ได้**
 *     r2.dev กับ lifecycle ต้องดูเองใน dashboard (docs/01-architecture.md §5)
 *   - CORS ไม่ส่ง ETag ออกมา → อัปไฟล์ส่งมอบแบบเป็นชิ้นไม่ได้ทั้งระบบ
 *   - CORS ยอมทุกโดเมน → เว็บอื่นใช้ URL ที่เซ็นไว้ของเราได้
 */
import { randomUUID } from "node:crypto";
import {
  AbortMultipartUploadCommand,
  CompleteMultipartUploadCommand,
  CreateMultipartUploadCommand,
  DeleteObjectsCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  UploadPartCommand,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import type { Environment } from "../lib/environment/beta-readiness";
import { FixturePreflightError } from "../lib/environment/fixture-preflight";
import { stagingCommand } from "./staging.mjs";
import { stagingStores } from "./staging-storage.mjs";

await stagingCommand(async ({ env, args }) => {
  if (args.length) throw new FixturePreflightError(["arguments:unexpected"]);
  const stores = stagingStores(env);
  try {
    await checkStorage(env, stores);
  } finally {
    stores.close();
  }
}, "development-or-staging");

async function checkStorage(env: Environment, stores: ReturnType<typeof stagingStores>) {
  const { endpoint, public: pub, private: priv } = stores;
  const base = new URL(env.R2_PUBLIC_BASE_URL!).origin;
  const origin = new URL(env.NEXT_PUBLIC_APP_URL!).origin;
  let failed = 0;
  const check = (label: string, ok: boolean, detail = "") => {
    if (!ok) failed += 1;
    console.log(`${ok ? "ok  " : "FAIL"}  ${label}${detail ? `  (${detail})` : ""}`);
  };
  const status = async (p: Promise<unknown>) => {
    try {
      await p;
      return 200;
    } catch (err) {
      return (err as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode ?? -1;
    }
  };

  const stamp = randomUUID();
  const pubKey = `_healthcheck/check-${stamp}.webp`;
  const privKey = `_healthcheck/check-${stamp}`;
  const body = crypto.getRandomValues(new Uint8Array(1234));

  let uploadId: string | undefined;
  try {
    /* ── ถังสาธารณะ: อัปผ่าน URL ที่เซ็น แล้วเปิดจากโดเมนสาธารณะ ── */
    const H = {
      "content-type": "image/webp",
      "cache-control": "public, max-age=31536000, immutable",
      "if-none-match": "*",
    };
    const putUrl = await getSignedUrl(
      pub.client,
      new PutObjectCommand({
        Bucket: pub.bucket,
        Key: pubKey,
        ContentType: H["content-type"],
        ContentLength: body.length,
        CacheControl: H["cache-control"],
        IfNoneMatch: "*",
      }),
      { expiresIn: 300, signableHeaders: new Set(Object.keys(H).concat("content-length")) },
    );
    check("public: presigned PUT", (await fetch(putUrl, { method: "PUT", headers: H, body })).status === 200);
    check("public: overwrite refused (412)", (await fetch(putUrl, { method: "PUT", headers: H, body })).status === 412);
    check(
      "public: wrong size refused (403)",
      (await fetch(putUrl, { method: "PUT", headers: H, body: new Uint8Array(99) })).status === 403,
    );
    const got = await fetch(`${base}/${pubKey}`, { redirect: "error" });
    check(
      "public: exact bytes at R2_PUBLIC_BASE_URL",
      got.status === 200 && Buffer.from(await got.arrayBuffer()).equals(body),
    );

    /* ── ถังส่วนตัว: multipart + ETag + URL ดาวน์โหลด ── */
    const mp = await priv.client.send(
      new CreateMultipartUploadCommand({ Bucket: priv.bucket, Key: privKey, ContentType: "application/zip" }),
    );
    uploadId = mp.UploadId;
    const partUrl = await getSignedUrl(
      priv.client,
      new UploadPartCommand({
        Bucket: priv.bucket,
        Key: privKey,
        UploadId: mp.UploadId,
        PartNumber: 1,
        ContentLength: body.length,
      }),
      { expiresIn: 300, signableHeaders: new Set(["content-length"]) },
    );
    // ส่ง Origin แบบที่เบราว์เซอร์ส่ง — Expose-Headers มากับคำตอบจริง ไม่ได้มากับ preflight
    const part = await fetch(partUrl, { method: "PUT", body, headers: { Origin: origin } });
    const etag = part.headers.get("etag");
    check("private: presigned part PUT returns ETag", part.status === 200 && !!etag);
    check(
      "cors private: browser can read ETag (ExposeHeaders)",
      part.headers.get("access-control-allow-origin") === origin &&
        (part.headers.get("access-control-expose-headers") ?? "")
          .toLowerCase()
          .split(",")
          .some((h) => h.trim() === "etag"),
    );
    await priv.client.send(
      new CompleteMultipartUploadCommand({
        Bucket: priv.bucket,
        Key: privKey,
        UploadId: mp.UploadId,
        MultipartUpload: { Parts: [{ PartNumber: 1, ETag: etag ?? "" }] },
      }),
    );
    uploadId = undefined;
    const getUrl = await getSignedUrl(
      priv.client,
      new GetObjectCommand({
        Bucket: priv.bucket,
        Key: privKey,
        ResponseContentDisposition: 'attachment; filename="x.zip"',
      }),
      { expiresIn: 60 },
    );
    const dl = await fetch(getUrl);
    check(
      "private: presigned GET with filename",
      dl.status === 200 &&
        (dl.headers.get("content-disposition") ?? "").startsWith("attachment") &&
        Buffer.from(await dl.arrayBuffer()).equals(body),
    );

    /* ── แยกสิทธิ์ ── */
    check(
      "isolation: public key cannot read private bucket",
      (await status(pub.client.send(new HeadObjectCommand({ Bucket: priv.bucket, Key: privKey })))) === 403,
    );
    check(
      "isolation: private key cannot read public bucket",
      (await status(priv.client.send(new HeadObjectCommand({ Bucket: pub.bucket, Key: pubKey })))) === 403,
    );
    const anon = await fetch(`${endpoint}/${priv.bucket}/${privKey}`);
    // ⚠️ ไม่ได้พิสูจน์ว่า r2.dev ของถังส่วนตัวปิดอยู่ — ดูหัวไฟล์
    check(
      "isolation: S3 endpoint refuses unsigned GET (r2.dev not checked)",
      [401, 403].includes(anon.status),
      `${anon.status}`,
    );

    /* ── CORS ── */
    for (const [label, bucket, key] of [
      ["public", pub.bucket, pubKey],
      ["private", priv.bucket, privKey],
    ] as const) {
      for (const candidate of [origin, "https://unrelated.invalid"]) {
        const requested = label === "public" ? ["content-type", "cache-control", "if-none-match"] : ["content-type"];
        const res = await fetch(`${endpoint}/${bucket}/${key}`, {
          method: "OPTIONS",
          redirect: "error",
          headers: {
            Origin: candidate,
            "Access-Control-Request-Method": "PUT",
            "Access-Control-Request-Headers": requested.join(","),
          },
        });
        const allowed = res.headers.get("access-control-allow-origin");
        if (candidate === origin) {
          const values = (header: string) =>
            (res.headers.get(header) ?? "")
              .toLowerCase()
              .split(",")
              .map((h) => h.trim());
          const headers = values("access-control-allow-headers");
          check(
            `cors ${label}: app origin allowed`,
            res.ok &&
              allowed === origin &&
              values("access-control-allow-methods").includes("put") &&
              requested.every((h) => headers.includes(h) || headers.includes("*")),
          );
        } else {
          check(`cors ${label}: unrelated origin refused`, res.status < 500 && !allowed);
        }
      }
    }
  } finally {
    const cleanup = await Promise.allSettled([
      ...[pub, priv].map(async (store) => {
        const result = await store.client.send(
          new DeleteObjectsCommand({
            Bucket: store.bucket,
            Delete: { Objects: [{ Key: store === pub ? pubKey : privKey }] },
          }),
        );
        if (result.Errors?.length) throw new Error("Cleanup failed");
      }),
      ...(uploadId
        ? [
            priv.client.send(
              new AbortMultipartUploadCommand({
                Bucket: priv.bucket,
                Key: privKey,
                UploadId: uploadId,
              }),
            ),
          ]
        : []),
    ]);
    check(
      "temporary objects and multipart cleanup",
      cleanup.every((r) => r.status === "fulfilled"),
    );
  }

  console.log(
    failed === 0
      ? "\nall checks passed — r2.dev off on the private bucket and the lifecycle rule are NOT checked here, see docs/01-architecture.md §5"
      : `\n${failed} check(s) FAILED`,
  );
  process.exitCode = failed === 0 ? 0 : 1;
}
