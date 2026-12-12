/**
 * Brand policy contract. Brands keep this object under the `threads` key of the
 * `enterprise-policy` JSON block in their own private AGENTS.md. The agent sends it
 * with each batch; threadsgate stores an audit snapshot keyed by its SHA-256.
 */
import { sha256Hex, stableStringify } from "./hash";

export interface BrandPolicy {
  brand_id: string;
  display_name: string;
  timezone: string;
  /** Local wall-clock publishing slots, "HH:MM", in `timezone`. */
  slots: string[];
  max_posts_per_day: number;
  /** Max links allowed in the first (root) segment (e.g. 0 to keep links in 2F replies). */
  primary_post_max_links: number;
  /** If non-empty, links in reply segments must point to one of these domains. */
  reply_link_allowed_domains: string[];
  /** Links to these domains are always rejected (e.g. free subdomains). */
  forbidden_link_domains: string[];
  banned_terms: string[];
  require_ai_label: boolean;
}

export class PolicyError extends Error {}

const SLOT_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const BRAND_ID_RE = /^[a-z0-9][a-z0-9-]{1,40}$/;

function isValidTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

function strList(v: unknown, field: string): string[] {
  if (v === undefined) return [];
  if (!Array.isArray(v) || v.some((x) => typeof x !== "string")) {
    throw new PolicyError(`\`${field}\` must be an array of strings`);
  }
  return v as string[];
}

export function parseBrandPolicy(raw: unknown): BrandPolicy {
  if (!raw || typeof raw !== "object") throw new PolicyError("policy must be an object");
  const r = raw as Record<string, unknown>;

  const brand_id = String(r.brand_id ?? "");
  if (!BRAND_ID_RE.test(brand_id)) throw new PolicyError("`brand_id` must be lowercase slug (a-z, 0-9, -)");

  const timezone = String(r.timezone ?? "");
  if (!isValidTimeZone(timezone)) throw new PolicyError(`invalid IANA \`timezone\`: ${timezone}`);

  const slots = strList(r.slots, "slots");
  if (slots.length === 0 || slots.some((s) => !SLOT_RE.test(s))) {
    throw new PolicyError("`slots` must be a non-empty list of HH:MM strings");
  }

  const max_posts_per_day = Number(r.max_posts_per_day ?? 5);
  if (!Number.isInteger(max_posts_per_day) || max_posts_per_day < 1 || max_posts_per_day > 250) {
    throw new PolicyError("`max_posts_per_day` must be an integer in 1..250");
  }

  const primary_post_max_links = Number(r.primary_post_max_links ?? 5);
  if (!Number.isInteger(primary_post_max_links) || primary_post_max_links < 0 || primary_post_max_links > 5) {
    throw new PolicyError("`primary_post_max_links` must be an integer in 0..5");
  }

  return {
    brand_id,
    display_name: String(r.display_name ?? brand_id),
    timezone,
    slots: [...new Set(slots)].sort(),
    max_posts_per_day,
    primary_post_max_links,
    reply_link_allowed_domains: strList(r.reply_link_allowed_domains, "reply_link_allowed_domains"),
    forbidden_link_domains: strList(r.forbidden_link_domains, "forbidden_link_domains"),
    banned_terms: strList(r.banned_terms, "banned_terms"),
    require_ai_label: Boolean(r.require_ai_label ?? false),
  };
}

export async function policyHash(policy: BrandPolicy): Promise<string> {
  return sha256Hex(stableStringify(policy));
}

const JSON_BLOCK_RE = /```json\s*(\{[\s\S]*?\})\s*```/g;

/**
 * Extract the brand `threads` policy from an AGENTS.md cartridge. Top-level
 * `banned_terms` are merged in so brand vernacular rules are enforced once.
 */
export function extractThreadsPolicyFromAgentsMd(markdown: string): BrandPolicy {
  for (const match of markdown.matchAll(JSON_BLOCK_RE)) {
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(match[1] ?? "");
    } catch {
      continue;
    }
    if (parsed && typeof parsed === "object" && parsed.threads && typeof parsed.threads === "object") {
      const threads = { ...(parsed.threads as Record<string, unknown>) };
      const top = Array.isArray(parsed.banned_terms) ? (parsed.banned_terms as unknown[]).map(String) : [];
      const own = Array.isArray(threads.banned_terms) ? (threads.banned_terms as unknown[]).map(String) : [];
      threads.banned_terms = [...new Set([...top, ...own])];
      return parseBrandPolicy(threads);
    }
  }
  throw new PolicyError("no `enterprise-policy` JSON block with a `threads` key found");
}
