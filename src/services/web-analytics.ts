/**
 * Brand-agnostic Website Traffic & Conversion Funnel analytics service.
 *
 * Supports two operator-neutral ingestion modes:
 *   1. Server-to-Server Pull (human configures HTTPS summary URL + AES-GCM encrypted Bearer token).
 *   2. Agent / Webhook Push (`POST /api/agent/analytics/web` with normalized zero-PII counts).
 *
 * Security invariants:
 *   - Only human approvers may configure/change `web_analytics_url` or its Bearer token (never agents).
 *   - Strict HTTPS + anti-SSRF hostname validation rejects localhost, private IPv4/IPv6 ranges, and `.internal`.
 *   - Tokens are encrypted at rest via `TOKEN_ENC_KEY` and never returned by any API.
 */
import { decryptSecret, encryptSecret } from "../lib/crypto";
import type { Principal } from "../lib/auth";
import type { BrandRow, Store, WebAnalyticsSnapshotRow } from "../store";
import { HttpError } from "./posts";

export interface WebSourceRow {
  source: string;
  medium: string | null;
  campaign: string | null;
  visits: number;
}

export interface WebPageRow {
  path: string;
  visits: number;
  top_source: string | null;
}

export interface WebUtmContentRow {
  content: string;
  source: string | null;
  campaign: string | null;
  landing_path: string | null;
  visits: number;
}

export interface WebEventRow {
  event: string;
  label: string | null;
  category: string | null;
  count: number;
}

export interface WebAnalyticsPayload {
  site_url: string | null;
  window_days: number;
  totals: {
    visits: number;
    tool_uses: number;
    payment_opens: number;
    payment_clicks: number;
  };
  by_source: WebSourceRow[];
  by_page: WebPageRow[];
  by_utm_content: WebUtmContentRow[];
  by_event: WebEventRow[];
  notes: string | null;
}

export interface WebAnalyticsView {
  brand_id: string;
  window_days: number;
  configured_url: string | null;
  has_token: boolean;
  source_mode: "pull" | "push" | null;
  fetched_at: string | null;
  error: string | null;
  data: WebAnalyticsPayload | null;
}

const PRIVATE_IPV4 = [
  /^127\./,
  /^10\./,
  /^169\.254\./,
  /^192\.168\./,
  /^172\.(1[6-9]|2\d|3[01])\./,
  /^0\./,
  /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./,
];

/** Reject non-HTTPS, credentials-in-URL, loopback, link-local, RFC1918, and internal hostnames. */
export function validateAnalyticsUrl(raw: string): string {
  const trimmed = raw.trim();
  let u: URL;
  try {
    u = new URL(trimmed);
  } catch {
    throw new HttpError(400, "BAD_ANALYTICS_URL", "web_analytics_url must be a valid HTTPS URL");
  }
  if (u.protocol !== "https:") {
    throw new HttpError(400, "BAD_ANALYTICS_URL", "web_analytics_url must use https://");
  }
  if (u.username || u.password) {
    throw new HttpError(400, "BAD_ANALYTICS_URL", "credentials in URL are not allowed; use Bearer token");
  }
  const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (
    !host ||
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    host === "::1" ||
    host.startsWith("fc") ||
    host.startsWith("fd") ||
    host.startsWith("fe80") ||
    PRIVATE_IPV4.some((re) => re.test(host))
  ) {
    throw new HttpError(400, "UNSAFE_ANALYTICS_URL", "web_analytics_url must point to a public HTTPS host");
  }
  return u.toString();
}

const num = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? Math.round(n) : 0;
};

const str = (v: unknown, max: number): string | null => {
  if (typeof v !== "string") return null;
  const t = v.trim();
  return t ? t.slice(0, max) : null;
};

const TOOL_EVENT_RE = /(calc|tool|xray|dimsum|compare|simulate|run|complete|copy)/i;
const PAY_OPEN_RE = /(tip_modal_open|tip_sheet_open|checkout_open|pay_open|pricing_open|tip_tab_switch|tip_tier_select)/i;
const PAY_CLICK_RE = /(tip_outbound_click|tip_hk\d+_click|checkout_click|pay_click|payment_click|purchase|subscribe_click)/i;
const VISIT_EVENT_RE = /^(page_visit|page_view|visit)$/i;

/**
 * Normalize either threadsgate's canonical `WebAnalyticsPayload` OR a site's compact
 * `{ days, bySource, byPage, byContent, byEvent }` summary response into one clean schema.
 */
export function normalizeWebAnalyticsPayload(raw: unknown, fallbackDays: number, fallbackSiteUrl?: string | null): WebAnalyticsPayload {
  if (!raw || typeof raw !== "object") {
    throw new HttpError(400, "BAD_ANALYTICS_PAYLOAD", "analytics payload must be a JSON object");
  }
  const r = raw as Record<string, unknown>;
  const windowDays = Math.min(90, Math.max(1, num(r.window_days ?? r.days) || fallbackDays));
  const siteUrl = str(r.site_url ?? r.siteUrl, 200) ?? fallbackSiteUrl ?? null;

  const rawSources = Array.isArray(r.by_source) ? r.by_source : Array.isArray(r.bySource) ? r.bySource : [];
  const by_source: WebSourceRow[] = rawSources
    .slice(0, 50)
    .map((item) => {
      const o = (item ?? {}) as Record<string, unknown>;
      return {
        source: str(o.source ?? o.utm_source ?? o.ref_source, 64) ?? "direct",
        medium: str(o.medium ?? o.utm_medium ?? o.channel, 48),
        campaign: str(o.campaign ?? o.utm_campaign, 80),
        visits: num(o.visits ?? o.count ?? o.cnt),
      };
    })
    .filter((x) => x.visits > 0)
    .sort((a, b) => b.visits - a.visits);

  const rawPages = Array.isArray(r.by_page) ? r.by_page : Array.isArray(r.byPage) ? r.byPage : [];
  const by_page: WebPageRow[] = rawPages
    .slice(0, 50)
    .map((item) => {
      const o = (item ?? {}) as Record<string, unknown>;
      return {
        path: str(o.path ?? o.landing_path, 160) ?? "/",
        visits: num(o.visits ?? o.count ?? o.cnt),
        top_source: str(o.top_source ?? o.utm_source, 64),
      };
    })
    .filter((x) => x.visits > 0)
    .sort((a, b) => b.visits - a.visits);

  const rawContent = Array.isArray(r.by_utm_content) ? r.by_utm_content : Array.isArray(r.byContent) ? r.byContent : [];
  const by_utm_content: WebUtmContentRow[] = rawContent
    .slice(0, 50)
    .map((item) => {
      const o = (item ?? {}) as Record<string, unknown>;
      return {
        content: str(o.content ?? o.utm_content ?? o.ref_source, 96) ?? "(untagged)",
        source: str(o.source ?? o.utm_source, 64),
        campaign: str(o.campaign ?? o.utm_campaign, 80),
        landing_path: str(o.landing_path ?? o.path, 160),
        visits: num(o.visits ?? o.count ?? o.cnt),
      };
    })
    .filter((x) => x.visits > 0)
    .sort((a, b) => b.visits - a.visits);

  const rawEvents = Array.isArray(r.by_event) ? r.by_event : Array.isArray(r.byEvent) ? r.byEvent : [];
  const eventMap = new Map<string, WebEventRow>();
  for (const item of rawEvents.slice(0, 100)) {
    const o = (item ?? {}) as Record<string, unknown>;
    const event = str(o.event ?? o.event_name, 64);
    if (!event) continue;
    const count = num(o.count ?? o.cnt ?? o.event_count);
    if (count <= 0) continue;
    const prev = eventMap.get(event);
    if (prev) {
      prev.count += count;
    } else {
      eventMap.set(event, {
        event,
        label: str(o.label, 80),
        category: str(o.category, 32),
        count,
      });
    }
  }
  const by_event = [...eventMap.values()].sort((a, b) => b.count - a.count);

  // Derive fallback funnel totals from events/sources when explicit totals are omitted.
  const explicitTotals = (r.totals && typeof r.totals === "object" ? r.totals : null) as Record<string, unknown> | null;
  const sourceVisitSum = by_source.reduce((acc, s) => acc + s.visits, 0);
  const eventVisitSum = by_event.filter((e) => VISIT_EVENT_RE.test(e.event)).reduce((acc, e) => acc + e.count, 0);
  const derivedToolUses = by_event
    .filter((e) => !VISIT_EVENT_RE.test(e.event) && !PAY_OPEN_RE.test(e.event) && !PAY_CLICK_RE.test(e.event) && TOOL_EVENT_RE.test(e.event))
    .reduce((acc, e) => acc + e.count, 0);
  const derivedPayOpens = by_event
    .filter((e) => e.category === "payment_open" || /^(tip_modal_open|tip_sheet_open|checkout_open|pay_open)$/i.test(e.event))
    .reduce((acc, e) => acc + e.count, 0);
  const derivedPayClicks = by_event
    .filter((e) => e.category === "payment_click" || PAY_CLICK_RE.test(e.event))
    .reduce((acc, e) => acc + e.count, 0);

  const totals = {
    visits: explicitTotals?.visits !== undefined ? num(explicitTotals.visits) : Math.max(sourceVisitSum, eventVisitSum),
    tool_uses: explicitTotals?.tool_uses !== undefined ? num(explicitTotals.tool_uses) : derivedToolUses,
    payment_opens: explicitTotals?.payment_opens !== undefined ? num(explicitTotals.payment_opens) : derivedPayOpens,
    payment_clicks: explicitTotals?.payment_clicks !== undefined ? num(explicitTotals.payment_clicks) : derivedPayClicks,
  };

  return {
    site_url: siteUrl,
    window_days: windowDays,
    totals,
    by_source,
    by_page,
    by_utm_content,
    by_event,
    notes: str(r.notes, 280),
  };
}

export async function configureBrandWebAnalytics(
  store: Store,
  principal: Principal,
  brandId: string,
  encKey: string,
  raw: unknown,
  now = new Date(),
): Promise<{ configured_url: string | null; has_token: boolean }> {
  if (principal.kind !== "human") {
    throw new HttpError(403, "FORBIDDEN", "only human approvers may configure web analytics connectors");
  }
  const brand = await store.getBrand(brandId);
  if (!brand) throw new HttpError(404, "BRAND_NOT_FOUND", `brand ${brandId} not registered`);
  if (!raw || typeof raw !== "object") throw new HttpError(400, "BAD_BODY", "body must be a JSON object");
  const r = raw as Record<string, unknown>;
  const rawUrl = typeof r.web_analytics_url === "string" ? r.web_analytics_url.trim() : "";
  const at = now.toISOString();

  if (!rawUrl) {
    await store.setBrandWebAnalytics(
      brandId,
      { web_analytics_url: null, web_analytics_token_ciphertext: null, web_analytics_token_iv: null },
      at,
    );
    await store.audit({
      brand_id: brandId,
      post_id: null,
      actor: principal.email,
      action: "web_analytics.cleared",
      detail: {},
      at,
    });
    return { configured_url: null, has_token: false };
  }

  const validUrl = validateAnalyticsUrl(rawUrl);
  const rawToken = typeof r.bearer_token === "string" ? r.bearer_token.trim() : undefined;
  let ciphertext = brand.web_analytics_token_ciphertext ?? null;
  let iv = brand.web_analytics_token_iv ?? null;
  if (rawToken !== undefined) {
    if (rawToken.length === 0) {
      ciphertext = null;
      iv = null;
    } else {
      const enc = await encryptSecret(rawToken, encKey);
      ciphertext = enc.ciphertext;
      iv = enc.iv;
    }
  }
  await store.setBrandWebAnalytics(
    brandId,
    { web_analytics_url: validUrl, web_analytics_token_ciphertext: ciphertext, web_analytics_token_iv: iv },
    at,
  );
  await store.audit({
    brand_id: brandId,
    post_id: null,
    actor: principal.email,
    action: "web_analytics.configured",
    detail: { url_host: new URL(validUrl).host, has_token: Boolean(ciphertext) },
    at,
  });
  return { configured_url: validUrl, has_token: Boolean(ciphertext) };
}

export async function pushWebAnalyticsSnapshot(
  store: Store,
  principal: Principal,
  raw: unknown,
  now = new Date(),
): Promise<WebAnalyticsView> {
  if (!raw || typeof raw !== "object") throw new HttpError(400, "BAD_BODY", "body must be a JSON object");
  const r = raw as Record<string, unknown>;
  const brandId = str(r.brand_id, 64);
  if (!brandId) throw new HttpError(400, "BRAND_REQUIRED", "brand_id is required");
  const brand = await store.getBrand(brandId);
  if (!brand) throw new HttpError(404, "BRAND_NOT_FOUND", `brand ${brandId} not registered`);

  const payload = normalizeWebAnalyticsPayload(r, 30);
  const at = now.toISOString();
  const actor = principal.kind === "human" ? principal.email : "agent";
  const row: WebAnalyticsSnapshotRow = {
    brand_id: brandId,
    window_days: payload.window_days,
    site_url: payload.site_url,
    source_mode: "push",
    payload_json: JSON.stringify(payload),
    fetched_at: at,
    error: null,
  };
  await store.upsertWebAnalyticsSnapshot(row);
  await store.audit({
    brand_id: brandId,
    post_id: null,
    actor,
    action: "web_analytics.pushed",
    detail: {
      window_days: payload.window_days,
      visits: payload.totals.visits,
      tool_uses: payload.totals.tool_uses,
      payment_clicks: payload.totals.payment_clicks,
    },
    at,
  });
  return presentWebAnalytics(brand, row, payload.window_days);
}

export async function pullBrandWebAnalytics(
  store: Store,
  brand: BrandRow,
  encKey: string,
  opts: { days?: number; actor?: string; fetcher?: typeof fetch; now?: Date } = {},
): Promise<WebAnalyticsView> {
  const days = Math.min(90, Math.max(1, Math.round(opts.days ?? 30)));
  if (!brand.web_analytics_url) {
    throw new HttpError(409, "WEB_ANALYTICS_NOT_CONFIGURED", "brand has no web_analytics_url configured");
  }
  const safeBase = validateAnalyticsUrl(brand.web_analytics_url);
  const target = new URL(safeBase);
  target.searchParams.set("days", String(days));

  const headers: Record<string, string> = { accept: "application/json" };
  if (brand.web_analytics_token_ciphertext && brand.web_analytics_token_iv) {
    const token = await decryptSecret(brand.web_analytics_token_ciphertext, brand.web_analytics_token_iv, encKey);
    headers.authorization = `Bearer ${token}`;
  }

  const fetcher = opts.fetcher ?? ((input, init) => fetch(input, init));
  const at = (opts.now ?? new Date()).toISOString();
  const prev = await store.getWebAnalyticsSnapshot(brand.id, days);

  try {
    const res = await fetcher(target.toString(), { method: "GET", headers });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    const rawJson = (await res.json()) as unknown;
    const payload = normalizeWebAnalyticsPayload(rawJson, days, target.origin);
    const row: WebAnalyticsSnapshotRow = {
      brand_id: brand.id,
      window_days: days,
      site_url: payload.site_url ?? target.origin,
      source_mode: "pull",
      payload_json: JSON.stringify(payload),
      fetched_at: at,
      error: null,
    };
    await store.upsertWebAnalyticsSnapshot(row);
    if (opts.actor) {
      await store.audit({
        brand_id: brand.id,
        post_id: null,
        actor: opts.actor,
        action: "web_analytics.pulled",
        detail: { days, visits: payload.totals.visits, payment_clicks: payload.totals.payment_clicks },
        at,
      });
    }
    return presentWebAnalytics(brand, row, days);
  } catch (err) {
    const msg = err instanceof Error ? err.message.slice(0, 180) : "WEB_ANALYTICS_PULL_FAILED";
    const row: WebAnalyticsSnapshotRow = {
      brand_id: brand.id,
      window_days: days,
      site_url: prev?.site_url ?? target.origin,
      source_mode: "pull",
      payload_json: prev?.payload_json ?? "{}",
      fetched_at: at,
      error: msg,
    };
    await store.upsertWebAnalyticsSnapshot(row);
    return presentWebAnalytics(brand, row, days);
  }
}

export async function getBrandWebAnalytics(store: Store, brandId: string, days = 30): Promise<WebAnalyticsView> {
  const brand = await store.getBrand(brandId);
  if (!brand) throw new HttpError(404, "BRAND_NOT_FOUND", `brand ${brandId} not registered`);
  const clamped = Math.min(90, Math.max(1, Math.round(days)));
  const row = await store.getWebAnalyticsSnapshot(brandId, clamped);
  return presentWebAnalytics(brand, row, clamped);
}

function presentWebAnalytics(brand: BrandRow, row: WebAnalyticsSnapshotRow | null, days: number): WebAnalyticsView {
  let data: WebAnalyticsPayload | null = null;
  if (row?.payload_json) {
    try {
      const parsed = JSON.parse(row.payload_json);
      if (parsed && typeof parsed === "object" && parsed.totals) {
        data = parsed as WebAnalyticsPayload;
      }
    } catch {
      data = null;
    }
  }
  return {
    brand_id: brand.id,
    window_days: days,
    configured_url: brand.web_analytics_url ?? null,
    has_token: Boolean(brand.web_analytics_token_ciphertext),
    source_mode: row?.source_mode ?? null,
    fetched_at: row?.fetched_at ?? null,
    error: row?.error ?? null,
    data,
  };
}
