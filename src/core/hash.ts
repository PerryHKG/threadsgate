/** Canonical hashing: the cryptographic anchor of maker-checker approval. */

export interface MediaRef {
  sha256: string;
  ext: "png" | "jpg" | "webp";
  alt_text?: string;
}

export interface Segment {
  text: string;
  media: MediaRef[];
}

export interface CanonicalPost {
  brand_id: string;
  segments: Segment[];
  is_made_with_ai: boolean;
  topic_tag: string | null;
}

export async function sha256Hex(input: string | ArrayBuffer | Uint8Array): Promise<string> {
  const bytes: Uint8Array = typeof input === "string" ? new TextEncoder().encode(input) : input instanceof Uint8Array ? input : new Uint8Array(input);
  const digest = await crypto.subtle.digest("SHA-256", new Uint8Array(bytes));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** JSON with recursively sorted object keys so semantically equal payloads hash equally. */
export function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj)
    .filter((k) => obj[k] !== undefined)
    .sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(obj[k])}`).join(",")}}`;
}

/**
 * Hash of exactly what will be published. Schedule time is deliberately excluded:
 * approval locks *content*; slot changes are audited separately.
 */
export async function canonicalPostHash(post: CanonicalPost): Promise<string> {
  const canonical = {
    v: 1,
    brand_id: post.brand_id,
    is_made_with_ai: post.is_made_with_ai,
    topic_tag: post.topic_tag,
    segments: post.segments.map((s) => ({
      text: s.text,
      media: s.media.map((m) => ({ sha256: m.sha256, ext: m.ext, alt_text: m.alt_text ?? null })),
    })),
  };
  return sha256Hex(stableStringify(canonical));
}
