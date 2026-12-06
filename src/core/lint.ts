/**
 * Deterministic lint. P0 findings block approval; P1 findings are shown to the
 * reviewer as formatting hints (they are the usual cause of "agent pasted a wall
 * of text" problems).
 */
import type { Segment } from "./hash";
import type { BrandPolicy } from "./policy";
import { THREADS_MAX_CHARS, THREADS_MAX_LINKS, countThreadsChars, extractLinks, hostMatches, linkHost } from "./text";

export type Severity = "P0" | "P1";

export interface LintFinding {
  severity: Severity;
  code: string;
  segment: number;
  message: string;
}

export const MAX_MEDIA_PER_SEGMENT = 20;

const PLACEHOLDER_RE = /\{\{[^}]*\}\}|\[(?:待|TODO|TBD|PENDING|INSERT|填入)[^\]]*\]|待主席填入/i;
const MARKDOWN_ARTIFACT_RE = /\*\*[^*\n]+\*\*|(^|\n)#{1,6} |\\[$>*_#[\]()`~-]|(^|\n)>\s|\[[^\]\n]+\]\(https?:\/\/[^)]+\)/;

export function lintSegments(segments: Segment[], policy: BrandPolicy, opts: { isMadeWithAi: boolean }): LintFinding[] {
  const findings: LintFinding[] = [];
  const add = (severity: Severity, code: string, segment: number, message: string) =>
    findings.push({ severity, code, segment, message });

  if (segments.length === 0) {
    add("P0", "EMPTY_POST", 0, "Post has no segments.");
    return findings;
  }

  segments.forEach((seg, i) => {
    const label = i === 0 ? "1F" : `${i + 1}F`;
    const text = seg.text;

    // ---- Platform rules (Meta Threads API) ----
    if (text.trim().length === 0 && seg.media.length === 0) {
      add("P0", "EMPTY_SEGMENT", i, `${label}: text is empty and no media attached.`);
    }
    const chars = countThreadsChars(text);
    if (chars > THREADS_MAX_CHARS) {
      add("P0", "OVER_CHAR_LIMIT", i, `${label}: ${chars}/${THREADS_MAX_CHARS} characters (emoji count as UTF-8 bytes).`);
    }
    const links = extractLinks(text);
    if (links.length > THREADS_MAX_LINKS) {
      add("P0", "OVER_LINK_LIMIT", i, `${label}: ${links.length} links; Threads rejects posts with more than ${THREADS_MAX_LINKS}.`);
    }
    if (seg.media.length > MAX_MEDIA_PER_SEGMENT) {
      add("P0", "OVER_MEDIA_LIMIT", i, `${label}: ${seg.media.length} media items; carousel max is ${MAX_MEDIA_PER_SEGMENT}.`);
    }
    if (PLACEHOLDER_RE.test(text)) {
      add("P0", "UNFILLED_PLACEHOLDER", i, `${label}: contains an unfilled placeholder (e.g. "{{...}}" or "[待...]").`);
    }

    // ---- Brand rules (injected policy) ----
    const lower = text.toLowerCase();
    for (const term of policy.banned_terms) {
      if (term.trim() && lower.includes(term.toLowerCase())) {
        add("P0", "BANNED_TERM", i, `${label}: banned term "${term}".`);
      }
    }
    if (i === 0 && links.length > policy.primary_post_max_links) {
      add("P0", "PRIMARY_LINK_POLICY", i, `1F: ${links.length} link(s); brand allows ${policy.primary_post_max_links} in the root post.`);
    }
    for (const link of links) {
      const host = linkHost(link);
      if (!host) continue;
      if (policy.forbidden_link_domains.some((d) => hostMatches(host, d))) {
        add("P0", "FORBIDDEN_DOMAIN", i, `${label}: link to forbidden domain "${host}".`);
      } else if (i > 0 && policy.reply_link_allowed_domains.length > 0 && !policy.reply_link_allowed_domains.some((d) => hostMatches(host, d))) {
        add("P0", "REPLY_DOMAIN_NOT_ALLOWED", i, `${label}: "${host}" is not in the brand's allowed reply domains.`);
      }
    }

    // ---- Formatting hints (reader-friendly spacing) ----
    if (MARKDOWN_ARTIFACT_RE.test(text)) {
      add("P1", "MARKDOWN_ARTIFACT", i, `${label}: Markdown/escape artifacts (e.g. "**", "\\$", "# ") will appear literally on Threads.`);
    }
    if (/[ \t]+\n/.test(text)) {
      add("P1", "TRAILING_WHITESPACE", i, `${label}: trailing spaces at line ends.`);
    }
    if (/\n{4,}/.test(text)) {
      add("P1", "EXCESS_BLANK_LINES", i, `${label}: 3+ consecutive blank lines (Threads rendering pending calibration).`);
    }
    if (text !== text.trim()) {
      add("P1", "EDGE_WHITESPACE", i, `${label}: leading or trailing whitespace.`);
    }
    const longest = Math.max(0, ...text.split("\n\n").map((p) => countThreadsChars(p)));
    if (chars > 200 && longest > 220) {
      add("P1", "WALL_OF_TEXT", i, `${label}: a single paragraph runs ${longest} characters; consider breaking it up.`);
    }
    for (const m of seg.media) {
      if (!m.alt_text) add("P1", "MISSING_ALT_TEXT", i, `${label}: image ${m.sha256.slice(0, 8)} has no alt text.`);
    }
  });

  if (policy.require_ai_label && !opts.isMadeWithAi) {
    add("P0", "AI_LABEL_REQUIRED", 0, "Brand policy requires the AI-generated label (is_made_with_ai).");
  }

  return findings;
}

export function hasBlocking(findings: LintFinding[]): boolean {
  return findings.some((f) => f.severity === "P0");
}
