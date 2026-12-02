import sharp from "sharp";
import { MAX_EDGE, MAX_IMAGE_BYTES } from "./rules";

/** Bound the actual stream even when Content-Length is absent or inaccurate. */
export async function readImageBody(body: ReadableStream<Uint8Array> | null) {
  if (!body) throw new Error("empty");
  const reader = body.getReader(), chunks: Uint8Array[] = [];
  let bytes = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > MAX_IMAGE_BYTES) { await reader.cancel(); throw new RangeError("size"); }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  return Buffer.concat(chunks, bytes);
}

/** Only a complete decode and clean re-encode can produce the private object.
 * Refuse other decoders, multiple frames, oversized dimensions and truncated images.
 * Sharp strips EXIF, profiles and arbitrary input chunks by default. */
export async function normalizeReference(input: Buffer) {
  if (input.length > MAX_IMAGE_BYTES) throw new RangeError("size");
  if (input.length < 20 || input.toString("ascii", 0, 4) !== "RIFF" || input.toString("ascii", 8, 12) !== "WEBP" ||
    input.readUInt32LE(4) !== input.length - 8) throw new Error("format");
  const image = sharp(input, { failOn: "warning", limitInputPixels: MAX_EDGE ** 2 });
  const m = await image.metadata();
  if (m.format !== "webp" || (m.pages ?? 1) !== 1 || !m.width || !m.height || Math.max(m.width,m.height) > MAX_EDGE) throw new Error("format");
  const bytes = await image.webp({ quality: 88 }).toBuffer();
  if (!bytes.length || bytes.length > MAX_IMAGE_BYTES) throw new RangeError("size");
  return bytes;
}
