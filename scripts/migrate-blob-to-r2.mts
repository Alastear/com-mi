/**
 * ย้ายไฟล์ที่ยังอยู่บน Vercel Blob ไป R2 — รันครั้งเดียวตอนเปลี่ยนที่เก็บไฟล์
 *
 *   pnpm storage:migrate [--apply] --target-env <staging> --production-env <baseline>
 *
 * ทำอะไร:
 *   1. หาแถว `media` ที่ url / poster_url ยังชี้ไป *.blob.vercel-storage.com
 *   2. คัดลอกไฟล์ไป R2 **ด้วย key เดียวกับ pathname เดิม** — ถังที่ตรงกับ `access`
 *   3. ตรวจขนาดและ SHA-256 ในถังปลายทางให้ตรงต้นทาง แล้วค่อยแก้แถว:
 *        public  → url / poster_url ชี้ไป R2_PUBLIC_BASE_URL
 *        private → url เป็น "" (ถังส่วนตัวไม่มี URL เปิดตรง — ดู lib/delivery/register.ts)
 *
 * ⚠️ ใช้ key เดิมโดยตั้งใจ: โค้ดชุดเก่าที่ยังรันอยู่ระหว่าง deploy ใช้ `pathname`
 * ไปขอ URL จาก Vercel Blob ส่วนโค้ดชุดใหม่ใช้ค่าเดียวกันเป็น key ใน R2
 * รันสคริปต์นี้ก่อน deploy ได้ ทั้งสองชุดยังเปิดไฟล์ได้ครบ
 *
 * ⚠️ ต้องรัน `--apply` **ซ้ำอีกรอบหลัง deploy ใช้งานได้แล้ว** — ย้ายได้เฉพาะแถวที่มีตอนรัน
 * ไฟล์ที่อัปผ่านโค้ดชุดเก่าหลังรอบแรกยังอยู่บน Blob ไฟล์ส่งมอบแบบนั้นโหลดจาก R2 ได้ 404
 * ขั้นตอนเต็มอยู่ที่ docs/01-architecture.md §5 "ย้ายไฟล์เก่าจาก Vercel Blob"
 *
 * ⚠️ ไม่ลบอะไรจาก Vercel Blob — เก็บไว้เป็นทางถอยอย่างน้อย 30 วัน
 * รันซ้ำได้: แถวที่ย้ายแล้วไม่ตรงเงื่อนไขข้อ 1 อีก และไฟล์ที่มีใน R2 แล้วไม่ถูกอัปซ้ำ
 */
import { createHash } from "node:crypto";
import { neon } from "@neondatabase/serverless";
import { get } from "@vercel/blob";
import { GetObjectCommand, PutObjectCommand } from "@aws-sdk/client-s3";
import { blobStore } from "../lib/environment/beta-readiness";
import { FixturePreflightError } from "../lib/environment/fixture-preflight";
import { stagingCommand } from "./staging.mjs";
import { stagingStores } from "./staging-storage.mjs";

await stagingCommand(async ({ env: e, args }) => {
  if (args.length && (args.length !== 1 || args[0] !== "--apply"))
    throw new FixturePreflightError(["arguments:unexpected"]);
  if (!e.BLOB_READ_WRITE_TOKEN?.trim() || !e.BLOB_PRIVATE_READ_WRITE_TOKEN?.trim()) {
    throw new FixturePreflightError(["target:blob-credentials"]);
  }
  const apply = args[0] === "--apply";
  const sql = neon(e.DATABASE_URL!);
  const base = new URL(e.R2_PUBLIC_BASE_URL!).origin;
  const stores = stagingStores(e);
  try {
    const VERCEL = "%.blob.vercel-storage.com/%";
    const rows = (await sql`
      select id, access, pathname, url, poster_pathname, poster_url
      from media
      where url like ${VERCEL} or poster_url like ${VERCEL}
      order by created_at
    `) as Array<{
      id: string;
      access: string;
      pathname: string;
      url: string;
      poster_pathname: string | null;
      poster_url: string | null;
    }>;

    console.log(`${rows.length} row(s) still on Vercel Blob${apply ? "" : " (dry run — add --apply to copy)"}`);

    async function r2Digest(which: "public" | "private", key: string, bytes: number): Promise<string | null> {
      const s = stores[which];
      try {
        const res = await s.client.send(new GetObjectCommand({ Bucket: s.bucket, Key: key }));
        if (!res.Body || !(Symbol.asyncIterator in res.Body) || res.ContentLength !== bytes) {
          throw new FixturePreflightError(["storage:unexpected-object"]);
        }
        const hash = createHash("sha256");
        for await (const chunk of res.Body) hash.update(chunk);
        return hash.digest("hex");
      } catch (err) {
        if ((err as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode === 404) return null;
        throw err;
      }
    }

    // Check both URLs before attempting the first write, including in a dry run.
    function sourceFile(which: "public" | "private", pathname: string | null, url: string | null) {
      if (!url?.includes(".blob.vercel-storage.com/")) return null;
      const token = (which === "private" ? e.BLOB_PRIVATE_READ_WRITE_TOKEN! : e.BLOB_READ_WRITE_TOKEN!).trim();
      const source = new URL(url);
      if (
        !pathname || source.username || source.password ||
        source.origin !== `https://${blobStore(token)}.${which}.blob.vercel-storage.com` ||
        decodeURIComponent(source.pathname.slice(1)) !== pathname ||
        !/^[a-z0-9_/.-]+$/i.test(pathname) ||
        pathname.split("/").some((part) => !part || part === "." || part === "..")
      ) {
        throw new FixturePreflightError(["storage:unexpected-source"]);
      }
      return { which, pathname, token };
    }

    async function copy({ which, pathname, token }: NonNullable<ReturnType<typeof sourceFile>>): Promise<number> {
      const src = await get(pathname, { access: which, token, useCache: false });
      if (!src || src.statusCode !== 200) throw new FixturePreflightError(["storage:missing-source"]);
      const body = new Uint8Array(await new Response(src.stream).arrayBuffer());
      if (body.length !== src.blob.size) throw new FixturePreflightError(["storage:incomplete-source"]);
      const expected = createHash("sha256").update(body).digest("hex");
      const existing = await r2Digest(which, pathname, body.length);
      if (existing === expected) return body.length;
      if (existing !== null) throw new FixturePreflightError(["storage:conflicting-object"]);
      const s = stores[which];
      await s.client.send(
        new PutObjectCommand({
          Bucket: s.bucket,
          Key: pathname,
          Body: body,
          IfNoneMatch: "*",
          ContentType: src.blob.contentType,
          ...(which === "public" ? { CacheControl: "public, max-age=31536000, immutable" } : {}),
        }),
      );
      if ((await r2Digest(which, pathname, body.length)) !== expected)
        throw new FixturePreflightError(["storage:copy-mismatch"]);
      return body.length;
    }

    let moved = 0;
    for (const row of rows) {
      const which = row.access;
      if (which !== "private" && which !== "public") throw new FixturePreflightError(["storage:unknown-access"]);
      const main = sourceFile(which, row.pathname, row.url);
      const poster = sourceFile(which, row.poster_pathname, row.poster_url);
      const files = [main, poster].filter((file) => file !== null);
      if (!files.length) throw new FixturePreflightError(["storage:unexpected-source"]);

      console.log(`${which}: ${files.length} object(s)`);
      if (!apply) continue;

      for (const f of files) {
        const size = await copy(f);
        console.log(`    verified ${size} B`);
      }

      // Only rewrite the fields whose contents we actually verified.
      const url = !main ? row.url : which === "public" ? `${base}/${main.pathname}` : "";
      const posterUrl = !poster ? row.poster_url : which === "public" ? `${base}/${poster.pathname}` : null;
      const changed = await sql`update media set url = ${url}, poster_url = ${posterUrl} where id = ${row.id}
        and access=${which} and pathname=${row.pathname} and url=${row.url}
        and poster_pathname is not distinct from ${row.poster_pathname} and poster_url is not distinct from ${row.poster_url}
        returning id`;
      if (!changed.length) throw new FixturePreflightError(["storage:row-changed"]);
      moved += 1;
    }

    if (apply) console.log(`done: ${moved} row(s) now point at R2`);
  } finally {
    stores.close();
  }
});
