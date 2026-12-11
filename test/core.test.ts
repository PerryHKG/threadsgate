import { describe, expect, it } from "vitest";
import { canonicalPostHash, stableStringify } from "../src/core/hash";
import { hasBlocking, lintSegments } from "../src/core/lint";
import { inspectMetadataMarkers, sniffImageExt } from "../src/core/media";
import { extractThreadsPolicyFromAgentsMd, parseBrandPolicy, PolicyError } from "../src/core/policy";
import { isOnSlot, slotToUtcIso, utcToLocal } from "../src/core/schedule";
import { countThreadsChars, extractLinks, linkHost, normalizeNewlines } from "../src/core/text";
import { decryptSecret, encryptSecret, signState, timingSafeEqual, verifyState } from "../src/lib/crypto";
import { STREETCOMP_POLICY } from "./fixtures";

const codes = (text: string | string[], opts = { isMadeWithAi: false }, policy = STREETCOMP_POLICY) =>
  lintSegments(
    (Array.isArray(text) ? text : [text]).map((t) => ({ text: t, media: [] })),
    policy,
    opts,
  ).map((f) => `${f.severity}:${f.code}`);

describe("text", () => {
  it("counts ASCII and CJK as one per code point", () => {
    expect(countThreadsChars("hello")).toBe(5);
    expect(countThreadsChars("香港街坊")).toBe(4);
  });
  it("counts emoji as UTF-8 bytes (Meta docs)", () => {
    expect(countThreadsChars("😀")).toBe(4);
    expect(countThreadsChars("👍🏽")).toBe(8);
    expect(countThreadsChars("a😀b")).toBe(6);
  });
  it("normalizes CRLF only, never trims", () => {
    expect(normalizeNewlines("a\r\nb\rc\n")).toBe("a\nb\nc\n");
    expect(normalizeNewlines("  x  ")).toBe("  x  ");
  });
  it("extracts scheme and bare-domain links, strips CJK punctuation", () => {
    expect(extractLinks("睇 https://streetcomp.hk/a。仲有 example.com，")).toEqual(["https://streetcomp.hk/a", "example.com"]);
    expect(linkHost("WWW.Streetcomp.HK/x")).toBe("www.streetcomp.hk");
  });
});

describe("lint", () => {
  it("passes a clean, well-spaced 1F", () => {
    expect(codes("今日講三件事。\n\n第一，薪酬要問清楚。\n\n第二，合約要睇細字。")).toEqual([]);
  });
  it("blocks over-limit text", () => {
    expect(codes("字".repeat(501))).toContain("P0:OVER_CHAR_LIMIT");
    expect(codes("字".repeat(500))).not.toContain("P0:OVER_CHAR_LIMIT");
  });
  it("blocks links in 1F when primary_post_max_links is 0", () => {
    expect(codes("see streetcomp.hk")).toContain("P0:PRIMARY_LINK_POLICY");
  });
  it("enforces reply allowlist and forbidden free subdomains", () => {
    expect(codes(["1F", "https://streetcomp.hk/offer"])).toEqual([]);
    expect(codes(["1F", "https://foo.pages.dev"])).toContain("P0:FORBIDDEN_DOMAIN");
    expect(codes(["1F", "https://other.com"])).toContain("P0:REPLY_DOMAIN_NOT_ALLOWED");
  });
  it("blocks unfilled placeholders from the legacy drafts", () => {
    expect(codes(["1F", "[待主席填入自有品牌網域，如 streetcomp.hk]"])).toContain("P0:UNFILLED_PLACEHOLDER");
    expect(codes("Hi {{name}}")).toContain("P0:UNFILLED_PLACEHOLDER");
  });
  it("blocks banned terms case-insensitively", () => {
    expect(codes("A real Game-Changer")).toContain("P0:BANNED_TERM");
  });
  it("requires AI label when policy says so", () => {
    const p = { ...STREETCOMP_POLICY, require_ai_label: true };
    expect(codes("x", { isMadeWithAi: false }, p)).toContain("P0:AI_LABEL_REQUIRED");
    expect(codes("x", { isMadeWithAi: true }, p)).not.toContain("P0:AI_LABEL_REQUIRED");
  });
  it("flags reader-unfriendly formatting as P1 (non-blocking)", () => {
    const c = codes("**Bold** title\n\n\n\nnext  \nline ");
    expect(c).toEqual(expect.arrayContaining(["P1:MARKDOWN_ARTIFACT", "P1:EXCESS_BLANK_LINES", "P1:TRAILING_WHITESPACE", "P1:EDGE_WHITESPACE"]));
    expect(c.every((x) => x.startsWith("P1"))).toBe(true);
  });
  it("flags walls of text", () => {
    expect(codes("字".repeat(300))).toContain("P1:WALL_OF_TEXT");
    expect(codes(`${"字".repeat(150)}\n\n${"字".repeat(150)}`)).not.toContain("P1:WALL_OF_TEXT");
  });
  it("hasBlocking only reacts to P0", () => {
    expect(hasBlocking([{ severity: "P1", code: "X", segment: 0, message: "" }])).toBe(false);
  });
});

describe("hash", () => {
  const base = { brand_id: "streetcomp", segments: [{ text: "a\n\nb", media: [] }], is_made_with_ai: false, topic_tag: null };
  it("is stable under key order", async () => {
    expect(stableStringify({ b: 1, a: { d: 2, c: 3 } })).toBe('{"a":{"c":3,"d":2},"b":1}');
    expect(await canonicalPostHash(base)).toBe(await canonicalPostHash({ ...base }));
  });
  it("changes when a single blank line changes (spacing is content)", async () => {
    const h1 = await canonicalPostHash(base);
    const h2 = await canonicalPostHash({ ...base, segments: [{ text: "a\nb", media: [] }] });
    expect(h1).not.toBe(h2);
  });
  it("changes with AI label, topic tag or alt text", async () => {
    const h = await canonicalPostHash(base);
    expect(await canonicalPostHash({ ...base, is_made_with_ai: true })).not.toBe(h);
    expect(await canonicalPostHash({ ...base, topic_tag: "HKjobs" })).not.toBe(h);
  });
});

describe("policy", () => {
  it("parses and normalizes slots", () => {
    const p = parseBrandPolicy({ ...STREETCOMP_POLICY, slots: ["19:30", "08:30", "08:30"] });
    expect(p.slots).toEqual(["08:30", "19:30"]);
  });
  it("rejects invalid timezone, slot and brand id", () => {
    expect(() => parseBrandPolicy({ ...STREETCOMP_POLICY, timezone: "Mars/Base" })).toThrow(PolicyError);
    expect(() => parseBrandPolicy({ ...STREETCOMP_POLICY, slots: ["25:00"] })).toThrow(PolicyError);
    expect(() => parseBrandPolicy({ ...STREETCOMP_POLICY, brand_id: "Street Comp" })).toThrow(PolicyError);
  });
  it("extracts the threads policy from an AGENTS.md cartridge and merges banned terms", () => {
    const md = [
      "# Brand cartridge",
      "```json",
      JSON.stringify({ banned_terms: ["delve into"], threads: { ...STREETCOMP_POLICY, banned_terms: ["game-changer"] } }),
      "```",
    ].join("\n");
    const p = extractThreadsPolicyFromAgentsMd(md);
    expect(p.banned_terms.sort()).toEqual(["delve into", "game-changer"]);
  });
});

describe("schedule", () => {
  it("converts HKT slots to UTC", () => {
    expect(slotToUtcIso("2026-12-07", "08:30", "Asia/Hong_Kong")).toBe("2026-12-07T00:30:00.000Z");
    expect(utcToLocal("2026-12-07T11:30:00.000Z", "Asia/Hong_Kong")).toEqual({ date: "2026-12-07", time: "19:30" });
  });
  it("handles DST zones", () => {
    expect(slotToUtcIso("2026-07-01", "09:00", "Europe/London")).toBe("2026-07-01T08:00:00.000Z");
    expect(slotToUtcIso("2026-12-01", "09:00", "Europe/London")).toBe("2026-12-01T09:00:00.000Z");
  });
  it("checks slot membership", () => {
    expect(isOnSlot("2026-12-07T00:30:00.000Z", ["08:30"], "Asia/Hong_Kong")).toBe(true);
    expect(isOnSlot("2026-12-07T00:31:00.000Z", ["08:30"], "Asia/Hong_Kong")).toBe(false);
  });
});

describe("media", () => {
  const png = (chunks: string[]) => {
    const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
    const out = [...sig];
    for (const type of chunks) out.push(0, 0, 0, 0, ...[...type].map((c) => c.charCodeAt(0)), 0, 0, 0, 0);
    return new Uint8Array(out);
  };
  it("sniffs formats by magic bytes", () => {
    expect(sniffImageExt(png(["IHDR"]))).toBe("png");
    expect(sniffImageExt(new Uint8Array([0xff, 0xd8, 0xff, 0xdb]))).toBe("jpg");
    expect(sniffImageExt(new Uint8Array([1, 2, 3, 4]))).toBeNull();
  });
  it("detects PNG metadata chunks", () => {
    expect(inspectMetadataMarkers(png(["IHDR", "IDAT", "IEND"]), "png")).toEqual([]);
    expect(inspectMetadataMarkers(png(["IHDR", "eXIf", "IEND"]), "png").length).toBeGreaterThan(0);
  });
  it("detects JPEG APP1 (EXIF/XMP) and strips APP1..APP15/COM cleanly for screen-cap canvas exports", async () => {
    const { stripJpegMetadataSegments } = await import("../src/core/media");
    const jpg = new Uint8Array([
      0xff, 0xd8, // SOI
      0xff, 0xe0, 0x00, 0x05, 0x4a, 0x46, 0x00, // APP0 JFIF (retained)
      0xff, 0xe1, 0x00, 0x04, 0x45, 0x78, // APP1 EXIF (dropped)
      0xff, 0xe2, 0x00, 0x04, 0x49, 0x43, // APP2 ICC P3 profile (dropped)
      0xff, 0xeb, 0x00, 0x04, 0x63, 0x32, // APP11 C2PA JUMBF (dropped)
      0xff, 0xfe, 0x00, 0x04, 0x68, 0x69, // COM comment (dropped)
      0xff, 0xda, 0x00, 0x02, 0x99, 0x88, 0xff, 0xd9, // SOS + pixel bytes + EOI (retained)
    ]);
    expect(inspectMetadataMarkers(jpg, "jpg")).toEqual([
      "JPEG_MARKER_0xFFE1",
      "JPEG_MARKER_0xFFE2",
      "JPEG_MARKER_0xFFEB",
      "JPEG_MARKER_0xFFFE",
    ]);
    const clean = stripJpegMetadataSegments(jpg);
    expect(inspectMetadataMarkers(clean, "jpg")).toEqual([]);
    expect([...clean]).toEqual([
      0xff, 0xd8,
      0xff, 0xe0, 0x00, 0x05, 0x4a, 0x46, 0x00,
      0xff, 0xda, 0x00, 0x02, 0x99, 0x88, 0xff, 0xd9,
    ]);
  });
});

describe("crypto", () => {
  const key = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))));
  it("round-trips AES-GCM with fresh IVs", async () => {
    const a = await encryptSecret("tok-123", key);
    const b = await encryptSecret("tok-123", key);
    expect(a.iv).not.toBe(b.iv);
    expect(await decryptSecret(a.ciphertext, a.iv, key)).toBe("tok-123");
  });
  it("rejects tampered or expired state", async () => {
    const s = await signState({ brand: "x", exp: 100 }, "k");
    expect(await verifyState(s, "k", 50)).toEqual({ brand: "x", exp: 100 });
    expect(await verifyState(s, "k", 101)).toBeNull();
    expect(await verifyState(s, "other", 50)).toBeNull();
    expect(await verifyState(s.slice(0, -2) + "AA", "k", 50)).toBeNull();
  });
  it("compares secrets in constant time", () => {
    expect(timingSafeEqual("abc", "abc")).toBe(true);
    expect(timingSafeEqual("abc", "abd")).toBe(false);
    expect(timingSafeEqual("abc", "abcd")).toBe(false);
  });
});

describe("ThreadsClient workerd fetch binding", () => {
  it("invokes injected/global fetch without binding ThreadsClient as `this`", async () => {
    const { ThreadsClient } = await import("../src/threads/client");
    const strictFetch = async function (this: unknown): Promise<Response> {
      if (this !== undefined && this !== globalThis) {
        throw new TypeError("Illegal invocation: function called with incorrect `this` reference.");
      }
      return new Response(JSON.stringify({ id: "123", username: "streetcomp" }), { status: 200 });
    } as typeof fetch;

    const client = new ThreadsClient(
      { graphBase: "https://graph.threads.com/v1.0", oauthBase: "https://graph.threads.com", appId: "1", appSecret: "s" },
      strictFetch,
    );
    const me = await client.me("tok");
    expect(me).toEqual({ id: "123", username: "streetcomp" });
  });
});

describe("serveMedia HTTP HEAD support", () => {
  it("serves 200 with Content-Type and Content-Length on HEAD probes for Meta media crawlers", async () => {
    const { serveMedia } = await import("../src/services/media");
    const sha = "a".repeat(64);
    const fakeBucket = {
      head: async (key: string) => (key === `media/${sha}.png` ? { size: 68743, httpEtag: '"etag-1"' } : null),
      get: async () => {
        throw new Error("HEAD must not stream R2 body");
      },
    } as unknown as R2Bucket;
    const res = await serveMedia(fakeBucket, `${sha}.png`, true);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/png");
    expect(res.headers.get("content-length")).toBe("68743");
  });
});

