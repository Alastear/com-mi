import assert from "node:assert/strict";
import { test } from "node:test";
import sharp from "sharp";
import { normalizeReference, readImageBody } from "./image";
import { MAX_IMAGE_BYTES, ReferenceIds, referenceName } from "./rules";

test("private reference storage receives only decoded static pixels with metadata stripped", async () => {
  const src = sharp({create:{width:32,height:24,channels:3,background:"navy"}});
  const original = await src.clone().withMetadata({orientation:3}).webp().toBuffer();
  assert.ok((await sharp(original).metadata()).exif);
  const clean = await normalizeReference(original), meta = await sharp(clean).metadata();
  assert.deepEqual([meta.format,meta.width,meta.height,meta.exif,meta.icc],["webp",32,24,undefined,undefined]);
  await assert.rejects(normalizeReference(await src.clone().png().toBuffer()));
  await assert.rejects(normalizeReference(Buffer.from("<svg/>")));
  await assert.rejects(normalizeReference(original.subarray(0,-12)));
  await assert.rejects(normalizeReference(Buffer.concat([original,Buffer.from("tail")])));
  await assert.rejects(normalizeReference(await sharp({create:{width:1601,height:1,channels:3,background:"red"}}).webp().toBuffer()));
});
test("stream limit applies to chunked data and filenames cannot change download headers or object paths", async () => {
  let cancelled = false;
  const body = new ReadableStream<Uint8Array>({start(c){c.enqueue(new Uint8Array(MAX_IMAGE_BYTES)); c.enqueue(new Uint8Array(1));}, cancel(){cancelled=true;}});
  await assert.rejects(readImageBody(body),RangeError); assert.equal(cancelled,true);
  assert.equal(referenceName("../draft/ตัวละคร\u202e\r\n.png"),"ตัวละคร.webp");
  assert.equal(referenceName("..."),"reference.webp");
  assert.ok(!ReferenceIds.safeParse(["not-a-ref"]).success);
  const id = "ref_01M8RJ39J7F7XGP07SWWAG";
  assert.ok(ReferenceIds.safeParse([id]).success && !ReferenceIds.safeParse([id,id]).success);
});
