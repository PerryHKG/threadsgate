/**
 * Content-addressed media store on R2. Upload refuses (never silently strips)
 * images that still carry EXIF/XMP/C2PA/ICC-style metadata: hygiene is the
 * maker's job, enforcement is ours.
 */
import { sha256Hex, type MediaRef } from "../core/hash";
import { CONTENT_TYPES, MAX_IMAGE_BYTES, inspectMetadataMarkers, sniffImageExt, type ImageExt } from "../core/media";
import { HttpError } from "./posts";

export const mediaKey = (m: Pick<MediaRef, "sha256" | "ext">) => `media/${m.sha256}.${m.ext}`;

export async function putMedia(bucket: R2Bucket, data: Uint8Array): Promise<{ sha256: string; ext: ImageExt; bytes: number; created: boolean }> {
  if (data.byteLength === 0) throw new HttpError(400, "EMPTY_MEDIA", "empty body");
  if (data.byteLength > MAX_IMAGE_BYTES) throw new HttpError(413, "MEDIA_TOO_LARGE", `max ${MAX_IMAGE_BYTES} bytes`);
  const ext = sniffImageExt(data);
  if (!ext) throw new HttpError(415, "UNSUPPORTED_MEDIA", "only PNG, JPEG and WebP are accepted");
  const markers = inspectMetadataMarkers(data, ext);
  if (markers.length > 0) {
    throw new HttpError(422, "MEDIA_METADATA", "image carries metadata; strip it before upload (scripts/strip_exif.py)", markers);
  }
  const sha256 = await sha256Hex(data);
  const key = mediaKey({ sha256, ext });
  if (await bucket.head(key)) return { sha256, ext, bytes: data.byteLength, created: false };
  await bucket.put(key, data, {
    httpMetadata: { contentType: CONTENT_TYPES[ext], cacheControl: "public, max-age=31536000, immutable" },
  });
  return { sha256, ext, bytes: data.byteLength, created: true };
}

const FILE_RE = /^([a-f0-9]{64})\.(png|jpg|webp)$/;

export async function serveMedia(bucket: R2Bucket, file: string, headOnly = false): Promise<Response> {
  const m = FILE_RE.exec(file);
  if (!m) return new Response("not found", { status: 404 });
  if (headOnly) {
    const meta = await bucket.head(`media/${file}`);
    if (!meta) return new Response(null, { status: 404 });
    return new Response(null, {
      headers: {
        "content-type": CONTENT_TYPES[m[2] as ImageExt],
        "content-length": String(meta.size),
        "cache-control": "public, max-age=31536000, immutable",
        etag: meta.httpEtag,
        "x-content-type-options": "nosniff",
      },
    });
  }
  const obj = await bucket.get(`media/${file}`);
  if (!obj) return new Response("not found", { status: 404 });
  return new Response(obj.body, {
    headers: {
      "content-type": CONTENT_TYPES[m[2] as ImageExt],
      "content-length": String(obj.size),
      "cache-control": "public, max-age=31536000, immutable",
      etag: obj.httpEtag,
      "x-content-type-options": "nosniff",
    },
  });
}
