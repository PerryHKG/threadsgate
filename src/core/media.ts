/**
 * Image metadata gate (TypeScript port of the kernel's `scripts/strip_exif.py`
 * inspector). Rejects EXIF/XMP/IPTC/C2PA payloads and non-allowlisted PNG chunks.
 */

export type ImageExt = "png" | "jpg" | "webp";

const FORBIDDEN_SIGNATURES: Array<[string, string]> = [
  ["EXIF_HEADER", "Exif\u0000\u0000"],
  ["XMP_NAMESPACE", "http://ns.adobe.com/xap/1.0/"],
  ["XMP_EXT_NAMESPACE", "http://ns.adobe.com/xmp/extension/"],
  ["IPTC_PHOTOSHOP", "Photoshop 3.0"],
  ["C2PA_URN", "urn:c2pa"],
  ["C2PA_JUMBF", "c2pa.assertions"],
  ["C2PA_MANIFEST", "c2pa.claim"],
];

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const PNG_ALLOWED_CHUNKS = new Set(["IHDR", "PLTE", "tRNS", "IDAT", "IEND", "pHYs", "sRGB", "gAMA", "cHRM"]);

export const MAX_IMAGE_BYTES = 8 * 1024 * 1024; // Threads image limit

function indexOfBytes(haystack: Uint8Array, needle: Uint8Array): number {
  outer: for (let i = 0; i + needle.length <= haystack.length; i++) {
    for (let j = 0; j < needle.length; j++) {
      if (haystack[i + j] !== needle[j]) continue outer;
    }
    return i;
  }
  return -1;
}

export function sniffImageExt(data: Uint8Array): ImageExt | null {
  if (PNG_SIGNATURE.every((b, i) => data[i] === b)) return "png";
  if (data[0] === 0xff && data[1] === 0xd8) return "jpg";
  if (
    data.length > 12 &&
    String.fromCharCode(...data.subarray(0, 4)) === "RIFF" &&
    String.fromCharCode(...data.subarray(8, 12)) === "WEBP"
  ) {
    return "webp";
  }
  return null;
}

export function inspectMetadataMarkers(data: Uint8Array, ext: ImageExt): string[] {
  const detected: string[] = [];
  for (const [label, sig] of FORBIDDEN_SIGNATURES) {
    const needle = Uint8Array.from(sig, (c) => c.charCodeAt(0));
    if (indexOfBytes(data, needle) >= 0) detected.push(label);
  }

  if (ext === "jpg") {
    let idx = 2;
    while (idx + 1 < data.length) {
      if (data[idx] !== 0xff) break;
      while (idx < data.length && data[idx] === 0xff) idx++;
      if (idx >= data.length) break;
      const marker = data[idx]!;
      idx++;
      if (marker === 0xd8 || marker === 0xd9 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) continue;
      if (marker === 0xda) break; // start of scan
      if (idx + 2 > data.length) break;
      const segLen = (data[idx]! << 8) | data[idx + 1]!;
      if (segLen < 2 || idx + segLen > data.length) break;
      if ((marker >= 0xe1 && marker <= 0xef) || marker === 0xfe) {
        const tag = `JPEG_MARKER_0xFF${marker.toString(16).toUpperCase()}`;
        if (!detected.includes(tag)) detected.push(tag);
      }
      idx += segLen;
    }
  } else if (ext === "png") {
    let idx = 8;
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    while (idx + 8 <= data.length) {
      const len = view.getUint32(idx);
      const type = String.fromCharCode(...data.subarray(idx + 4, idx + 8));
      const end = idx + 12 + len;
      if (end > data.length) break;
      if (!PNG_ALLOWED_CHUNKS.has(type)) detected.push(`PNG_CHUNK_${type}`);
      if (type === "IEND") break;
      idx = end;
    }
  } else if (ext === "webp") {
    let idx = 12;
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    while (idx + 8 <= data.length) {
      const fourcc = String.fromCharCode(...data.subarray(idx, idx + 4));
      const len = view.getUint32(idx + 4, true);
      if (fourcc === "EXIF" || fourcc === "XMP ") detected.push(`WEBP_CHUNK_${fourcc.trim()}`);
      idx += 8 + len + (len % 2);
    }
  }
  return [...new Set(detected)];
}

export const CONTENT_TYPES: Record<ImageExt, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  webp: "image/webp",
};

/**
 * Losslessly drop APP1..APP15 (0xFFE1..0xFFEF, including EXIF/XMP/ICC/C2PA) and
 * COM (0xFFFE) segments from a JPEG byte stream while keeping APP0 (JFIF) and
 * all quantization/Huffman/scan data intact. Used by browser `<canvas>` screen-cap
 * exports so wide-gamut mobile browsers (e.g. iOS P3 `APP2` ICC profiles) pass
 * `inspectMetadataMarkers` deterministically.
 */
export function stripJpegMetadataSegments(data: Uint8Array): Uint8Array {
  if (data.byteLength < 4 || data[0] !== 0xff || data[1] !== 0xd8) return data;
  const chunks: Uint8Array[] = [data.subarray(0, 2)];
  let idx = 2;
  while (idx + 1 < data.length) {
    if (data[idx] !== 0xff) return data;
    while (idx < data.length && data[idx] === 0xff) idx++;
    if (idx >= data.length) break;
    const marker = data[idx]!;
    idx++;
    if (marker === 0xd9) {
      chunks.push(new Uint8Array([0xff, 0xd9]));
      break;
    }
    if (marker === 0xd8 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) {
      chunks.push(new Uint8Array([0xff, marker]));
      continue;
    }
    if (marker === 0xda) {
      chunks.push(new Uint8Array([0xff, 0xda]), data.subarray(idx));
      break;
    }
    if (idx + 2 > data.length) return data;
    const segLen = (data[idx]! << 8) | data[idx + 1]!;
    if (segLen < 2 || idx + segLen > data.length) return data;
    if (!((marker >= 0xe1 && marker <= 0xef) || marker === 0xfe)) {
      chunks.push(new Uint8Array([0xff, marker]), data.subarray(idx, idx + segLen));
    }
    idx += segLen;
  }
  const total = chunks.reduce((acc, c) => acc + c.byteLength, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.byteLength;
  }
  return out;
}

