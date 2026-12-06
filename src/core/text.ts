/**
 * Text primitives. threadsgate never rewrites author text: the only transformation
 * applied at ingest is line-ending normalization (CRLF/CR -> LF), so the bytes the
 * reviewer approves are the bytes sent to Threads.
 */

export const THREADS_MAX_CHARS = 500;
export const THREADS_MAX_LINKS = 5;

/** Convert CRLF / lone CR to LF. Nothing else is touched (no trim, no NFC). */
export function normalizeNewlines(text: string): string {
  return text.replace(/\r\n?/g, "\n");
}

const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
const PICTOGRAPHIC = /\p{Extended_Pictographic}/u;
const utf8 = new TextEncoder();

/**
 * Character count as documented by Meta: "Text posts are limited to 500 characters.
 * Emojis are counted as the number of UTF-8 bytes."
 * Non-emoji graphemes count one per Unicode code point.
 * CALIBRATION: CJK and combining-sequence behaviour is pending Phase 0 fixtures.
 */
export function countThreadsChars(text: string): number {
  let total = 0;
  for (const { segment } of segmenter.segment(text)) {
    if (PICTOGRAPHIC.test(segment)) {
      total += utf8.encode(segment).length;
    } else {
      total += [...segment].length;
    }
  }
  return total;
}

// URL bodies stop at whitespace, quotes/brackets, CJK ideographs and CJK/full-width punctuation,
// because Cantonese copy often runs text straight after a link with no space.
const URL_BODY = "[^\\s<>\"'）)】」』\\u3000-\\u303F\\u3400-\\u9FFF\\uFF00-\\uFFEF]";
const URL_RE = new RegExp(
  `\\bhttps?:\\/\\/${URL_BODY}+|\\b(?:[a-z0-9-]+\\.)+(?:com|hk|net|org|io|co|app|dev|ai|me|sg|uk|us)(?:\\/${URL_BODY}*)?`,
  "gi",
);

/** Extract URL-like tokens (scheme-qualified or bare domains on common TLDs). */
export function extractLinks(text: string): string[] {
  return [...text.matchAll(URL_RE)].map((m) => m[0].replace(/[.,;:!?。，、！？]+$/u, ""));
}

/** Link positions (UTF-16 offsets) using the same rules as `extractLinks`; used for preview highlighting. */
export function linkRanges(text: string): { start: number; end: number }[] {
  return [...text.matchAll(URL_RE)].map((m) => {
    const trimmed = m[0].replace(/[.,;:!?。，、！？]+$/u, "");
    const start = m.index ?? 0;
    return { start, end: start + trimmed.length };
  });
}

/** Hostname of a link token, lower-cased, or null if unparsable. */
export function linkHost(link: string): string | null {
  try {
    const url = new URL(/^https?:\/\//i.test(link) ? link : `https://${link}`);
    return url.hostname.toLowerCase();
  } catch {
    return null;
  }
}

/** True if `host` equals `domain` or is a subdomain of it. */
export function hostMatches(host: string, domain: string): boolean {
  const d = domain.toLowerCase().replace(/^\.+/, "");
  return host === d || host.endsWith(`.${d}`);
}
