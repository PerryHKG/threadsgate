/**
 * Simulator data access. `HttpApi` talks to the Worker's /api/human/* routes.
 * `DemoApi` runs entirely in the browser using the SAME core lint/hash modules
 * as the server, so the demo behaves like production (stale-hash refusals included).
 */
import { canonicalPostHash, sha256Hex, type MediaRef, type Segment } from "../core/hash";
import { hasBlocking, lintSegments, type LintFinding } from "../core/lint";
import { inspectMetadataMarkers, sniffImageExt, type ImageExt } from "../core/media";
import { policyHash, type BrandPolicy } from "../core/policy";
import { slotToUtcIso, utcToLocal } from "../core/schedule";
import type { BrandSummary } from "../store";
import { ACME_DEMO_POLICY, ATELIER_DEMO_POLICY, demoNativePosts, demoPosts, demoRadarRuns, demoWebAnalytics } from "./demo-data";

export type { BrandSummary };
export type Status = "DRAFT" | "APPROVED" | "PUBLISHING" | "PUBLISHED" | "FAILED" | "RECONCILE_MISMATCH" | "REVOKED";
export type PostOrigin = "threadsgate" | "native";

export interface PostInsights {
  media_id: string;
  views: number | null;
  likes: number | null;
  replies: number | null;
  reposts: number | null;
  quotes: number | null;
  shares: number | null;
  fetched_at: string;
  error?: string | null;
}

export interface HookRanking {
  post_id: string | null;
  media_id: string;
  source: PostOrigin;
  scheduled_at: string;
  topic_tag: string | null;
  hook: string;
  permalink: string | null;
  score: number;
  engagement_rate: number | null;
  metrics: PostInsights;
}

export interface TopicPerformance {
  topic_tag: string;
  posts: number;
  total_views: number;
  total_engagements: number;
  avg_score: number;
}

export interface AccountProfileSummary {
  followers_count: number | null;
  profile_views_30d: number | null;
  link_clicks_30d: number | null;
  updated_at: string | null;
}

export interface InsightsSummary {
  brand_id: string;
  days: number;
  published_posts: number;
  managed_posts: number;
  native_posts: number;
  synced_posts: number;
  last_synced_at: string | null;
  account: AccountProfileSummary;
  totals: {
    views: number;
    likes: number;
    replies: number;
    reposts: number;
    quotes: number;
    shares: number;
  };
  top_hooks: HookRanking[];
  all_posts: HookRanking[];
  by_topic: TopicPerformance[];
}

export type RadarTopicStatus = "drafted" | "skipped_dup" | "parked" | "watching";

export interface RadarTopic {
  title: string;
  angle: string;
  market: string | null;
  source_name: string | null;
  source_url: string | null;
  published_at: string | null;
  heat_score: number | null;
  status: RadarTopicStatus;
  reason: string | null;
  post_id: string | null;
  candidate_group: string | null;
}

export interface RadarRunView {
  id: string;
  brand_id: string;
  run_at: string;
  market: string | null;
  summary: string | null;
  candidate_group: string | null;
  topics: RadarTopic[];
  created_by: string;
  created_at: string;
}

export type RadarDraftRequestStatus = "PENDING" | "FULFILLED" | "CANCELLED";

export interface RadarDraftRequestView {
  id: string;
  brand_id: string;
  radar_run_id: string | null;
  topic_title: string;
  angle: string;
  market: string | null;
  source_name: string | null;
  source_url: string | null;
  published_at: string | null;
  human_note: string | null;
  status: RadarDraftRequestStatus;
  requested_by: string;
  requested_at: string;
  fulfilled_post_id: string | null;
  fulfilled_at: string | null;
}

export interface RadarDraftRequestInput {
  brand_id: string;
  radar_run_id?: string | null;
  topic_title: string;
  angle?: string;
  market?: string | null;
  source_name?: string | null;
  source_url?: string | null;
  published_at?: string | null;
  human_note?: string | null;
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
  by_source: Array<{ source: string; medium: string | null; campaign: string | null; visits: number }>;
  by_page: Array<{ path: string; visits: number; top_source: string | null }>;
  by_utm_content: Array<{ content: string; source: string | null; campaign: string | null; landing_path: string | null; visits: number }>;
  by_event: Array<{ event: string; label: string | null; category: string | null; count: number }>;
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

export interface Post {
  id: string;
  brand_id: string;
  batch_id: string | null;
  candidate_group: string | null;
  reviewer_note: string | null;
  scheduled_at: string;
  status: Status;
  segments: Segment[];
  is_made_with_ai: boolean;
  topic_tag: string | null;
  content_sha256: string;
  approved_sha256: string | null;
  approved_by: string | null;
  approved_at: string | null;
  lint: LintFinding[];
  attempt_count: number;
  last_error: string | null;
  published: { segment: number; media_id: string; permalink: string | null; match: boolean }[];
  insights: PostInsights | null;
  updated_at: string;
}

export interface Brand {
  id: string;
  display_name: string;
  timezone: string;
  policy: BrandPolicy;
  policy_sha256: string;
  /** False until a human acknowledges the active policy; approvals are blocked meanwhile. */
  policy_acked: boolean;
  policy_acked_by: string | null;
  policy_acked_at: string | null;
  /** Proposed by the maker agent; not enforced until a human accepts it. */
  pending_policy: BrandPolicy | null;
  pending_policy_sha256: string | null;
  pending_since: string | null;
  threads_username: string | null;
  connected: boolean;
  web_analytics_url?: string | null;
  web_analytics_has_token?: boolean;
}

export interface AuditItem {
  actor: string;
  action: string;
  content_sha256?: string | null;
  at: string;
  detail?: Record<string, unknown>;
}

export interface Patch {
  segments?: Segment[];
  is_made_with_ai?: boolean;
  topic_tag?: string | null;
  reviewer_note?: string | null;
  local_date?: string;
  slot?: string;
  scheduled_at?: string;
}

export interface UploadedMedia {
  sha256: string;
  ext: ImageExt;
  bytes: number;
  created: boolean;
}

export interface PublishNowResult {
  outcome: { post_id: string; result: "PUBLISHED" | "RECONCILE_MISMATCH" | "FAILED" | "RETRY" | "SKIPPED"; reason?: string };
  post: Post;
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export interface Api {
  readonly demo: boolean;
  me(): Promise<{ email: string }>;
  brands(): Promise<BrandSummary[]>;
  brand(id: string): Promise<Brand>;
  posts(brandId: string, from: string, to: string): Promise<Post[]>;
  insights(brandId: string, days?: number): Promise<InsightsSummary>;
  refreshPostInsights(id: string): Promise<Post>;
  refreshBrandInsights(
    brandId: string,
    days?: number,
  ): Promise<{ synced: number; native_synced?: number; skipped?: number; failed: number; summary: InsightsSummary }>;
  radarRuns(brandId: string, limit?: number): Promise<RadarRunView[]>;
  radarRequests(brandId: string, limit?: number): Promise<RadarDraftRequestView[]>;
  requestRadarDraft(input: RadarDraftRequestInput): Promise<RadarDraftRequestView>;
  cancelRadarDraftRequest(id: string): Promise<RadarDraftRequestView>;
  webAnalytics(brandId: string, days?: number): Promise<WebAnalyticsView>;
  configureWebAnalytics(brandId: string, cfg: { web_analytics_url: string; bearer_token?: string }): Promise<{ configured_url: string | null; has_token: boolean }>;
  refreshWebAnalytics(brandId: string, days?: number): Promise<WebAnalyticsView>;
  patch(id: string, p: Patch): Promise<Post>;
  approve(id: string, sha: string): Promise<Post>;
  revoke(id: string): Promise<Post>;
  reopen(id: string): Promise<Post>;
  /** Human-only: release now through the same publisher gates as the schedule. */
  publishNow(id: string, sha: string): Promise<PublishNowResult>;
  audit(id: string): Promise<AuditItem[]>;
  ackPolicy(brandId: string, policySha: string): Promise<void>;
  rejectPolicy(brandId: string, policySha: string): Promise<void>;
  putMedia(data: Uint8Array, contentType: string): Promise<UploadedMedia>;
  mediaUrl(m: MediaRef): string;
}

export class HttpApi implements Api {
  readonly demo = false;
  private async call<T>(path: string, init?: RequestInit): Promise<T> {
    const res = await fetch(path, {
      ...init,
      credentials: "same-origin",
      headers: { "content-type": "application/json", ...(init?.headers ?? {}) },
    });
    const body = (await res.json().catch(() => ({}))) as { error?: string; message?: string };
    if (!res.ok) throw new ApiError(res.status, body.error ?? "HTTP_" + res.status, body.message ?? res.statusText);
    return body as T;
  }
  me() {
    return this.call<{ email: string }>("/api/human/me");
  }
  brands() {
    return this.call<BrandSummary[]>("/api/human/brands/list");
  }
  brand(id: string) {
    return this.call<Brand>(`/api/human/brands?brand=${encodeURIComponent(id)}`);
  }
  posts(brandId: string, from: string, to: string) {
    const q = new URLSearchParams({ brand: brandId, from, to });
    return this.call<Post[]>(`/api/human/posts?${q}`);
  }
  insights(brandId: string, days = 30) {
    const q = new URLSearchParams({ brand: brandId, days: String(days) });
    return this.call<InsightsSummary>(`/api/human/insights?${q}`);
  }
  refreshPostInsights(id: string) {
    return this.call<Post>(`/api/human/posts/${encodeURIComponent(id)}/insights/refresh`, { method: "POST", body: "{}" });
  }
  refreshBrandInsights(brandId: string, days = 30) {
    const q = new URLSearchParams({ days: String(days) });
    return this.call<{ synced: number; native_synced?: number; skipped?: number; failed: number; summary: InsightsSummary }>(
      `/api/human/brands/${encodeURIComponent(brandId)}/insights/refresh?${q}`,
      { method: "POST", body: "{}" },
    );
  }
  radarRuns(brandId: string, limit = 15) {
    const q = new URLSearchParams({ brand: brandId, limit: String(limit) });
    return this.call<RadarRunView[]>(`/api/human/radar?${q}`);
  }
  radarRequests(brandId: string, limit = 30) {
    const q = new URLSearchParams({ brand: brandId, limit: String(limit) });
    return this.call<RadarDraftRequestView[]>(`/api/human/radar/requests?${q}`);
  }
  requestRadarDraft(input: RadarDraftRequestInput) {
    return this.call<RadarDraftRequestView>("/api/human/radar/requests", {
      method: "POST",
      body: JSON.stringify(input),
    });
  }
  cancelRadarDraftRequest(id: string) {
    return this.call<RadarDraftRequestView>(`/api/human/radar/requests/${encodeURIComponent(id)}/cancel`, {
      method: "POST",
      body: "{}",
    });
  }
  webAnalytics(brandId: string, days = 30) {
    const q = new URLSearchParams({ brand: brandId, days: String(days) });
    return this.call<WebAnalyticsView>(`/api/human/web-analytics?${q}`);
  }
  configureWebAnalytics(brandId: string, cfg: { web_analytics_url: string; bearer_token?: string }) {
    return this.call<{ configured_url: string | null; has_token: boolean }>(
      `/api/human/brands/${encodeURIComponent(brandId)}/web-analytics`,
      { method: "PUT", body: JSON.stringify(cfg) },
    );
  }
  refreshWebAnalytics(brandId: string, days = 30) {
    const q = new URLSearchParams({ days: String(days) });
    return this.call<WebAnalyticsView>(`/api/human/brands/${encodeURIComponent(brandId)}/web-analytics/refresh?${q}`, {
      method: "POST",
      body: "{}",
    });
  }
  patch(id: string, p: Patch) {
    return this.call<Post>(`/api/human/posts/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify(p) });
  }
  approve(id: string, sha: string) {
    return this.call<Post>(`/api/human/posts/${encodeURIComponent(id)}/approve`, { method: "POST", body: JSON.stringify({ content_sha256: sha }) });
  }
  revoke(id: string) {
    return this.call<Post>(`/api/human/posts/${encodeURIComponent(id)}/revoke`, { method: "POST", body: "{}" });
  }
  reopen(id: string) {
    return this.call<Post>(`/api/human/posts/${encodeURIComponent(id)}/reopen`, { method: "POST", body: "{}" });
  }
  publishNow(id: string, sha: string) {
    return this.call<PublishNowResult>(`/api/human/posts/${encodeURIComponent(id)}/publish-now`, { method: "POST", body: JSON.stringify({ content_sha256: sha }) });
  }
  audit(id: string) {
    return this.call<AuditItem[]>(`/api/human/posts/${encodeURIComponent(id)}/audit`);
  }
  async ackPolicy(brandId: string, policySha: string) {
    await this.call(`/api/human/brands/${encodeURIComponent(brandId)}/policy/ack`, { method: "POST", body: JSON.stringify({ policy_sha256: policySha }) });
  }
  async rejectPolicy(brandId: string, policySha: string) {
    await this.call(`/api/human/brands/${encodeURIComponent(brandId)}/policy/reject`, { method: "POST", body: JSON.stringify({ policy_sha256: policySha }) });
  }
  putMedia(data: Uint8Array, contentType: string) {
    const ab = new Uint8Array(data).buffer;
    return this.call<UploadedMedia>("/api/human/media", {
      method: "PUT",
      headers: { "content-type": contentType },
      body: ab,
    });
  }
  mediaUrl(m: MediaRef) {
    return `/media/${m.sha256}.${m.ext}`;
  }
}

interface DemoBrandEntry {
  id: string;
  display_name: string;
  threads_username: string;
  connected: boolean;
  policy: BrandPolicy;
  policySha: string;
  pending: BrandPolicy | null;
  pendingSha: string | null;
}

export class DemoApi implements Api {
  readonly demo = true;
  private store = new Map<string, Post>();
  private log = new Map<string, AuditItem[]>();
  private brandMap = new Map<string, DemoBrandEntry>();
  private mediaBlobs = new Map<string, string>();
  private ready: Promise<void>;
  private readonly email = "you@example.com";

  constructor() {
    this.ready = (async () => {
      const acmeSha = await policyHash(ACME_DEMO_POLICY);
      // The maker agent "helpfully" tries to loosen two controls; it stays pending until you decide.
      const acmePending: BrandPolicy = { ...ACME_DEMO_POLICY, primary_post_max_links: 1, banned_terms: ["guaranteed yield"] };
      const acmePendingSha = await policyHash(acmePending);
      this.brandMap.set("acme", {
        id: "acme",
        display_name: "Acme Pay",
        threads_username: "acmepay",
        connected: true,
        policy: ACME_DEMO_POLICY,
        policySha: acmeSha,
        pending: acmePending,
        pendingSha: acmePendingSha,
      });

      const atSha = await policyHash(ATELIER_DEMO_POLICY);
      this.brandMap.set("atelier", {
        id: "atelier",
        display_name: "Atelier Kōbō 工坊",
        threads_username: "atelier.kobo",
        connected: true,
        policy: ATELIER_DEMO_POLICY,
        policySha: atSha,
        pending: null,
        pendingSha: null,
      });

      for (const p of await demoPosts()) {
        this.store.set(p.id, p);
        this.log.set(p.id, [{ actor: "agent", action: "post.created", content_sha256: p.content_sha256, at: p.updated_at }]);
      }
    })();
  }
  private async get(id: string): Promise<Post> {
    await this.ready;
    const p = this.store.get(id);
    if (!p) throw new ApiError(404, "POST_NOT_FOUND", "post not found");
    return p;
  }
  private async getBrandEntry(id: string): Promise<DemoBrandEntry> {
    await this.ready;
    const b = this.brandMap.get(id) ?? this.brandMap.get("acme")!;
    return b;
  }
  private audit_(p: Post, action: string, detail?: Record<string, unknown>) {
    this.log.get(p.id)?.push({ actor: this.email, action, content_sha256: p.content_sha256, at: new Date().toISOString(), detail });
  }
  private clone(p: Post): Post {
    return JSON.parse(JSON.stringify(p)) as Post;
  }
  async me() {
    return { email: this.email };
  }
  async brands(): Promise<BrandSummary[]> {
    await this.ready;
    return [...this.brandMap.values()].map((b) => {
      const posts = [...this.store.values()].filter((p) => p.brand_id === b.id);
      return {
        id: b.id,
        display_name: b.display_name,
        timezone: b.policy.timezone,
        threads_username: b.threads_username,
        connected: b.connected,
        policy_acked: true,
        has_pending_policy: b.pending !== null,
        draft_count: posts.filter((p) => p.status === "DRAFT").length,
        approved_count: posts.filter((p) => p.status === "APPROVED").length,
      };
    });
  }
  async brand(id: string): Promise<Brand> {
    const b = await this.getBrandEntry(id);
    return {
      id: b.id,
      display_name: b.display_name,
      timezone: b.policy.timezone,
      policy: b.policy,
      policy_sha256: b.policySha,
      policy_acked: true,
      policy_acked_by: this.email,
      policy_acked_at: null,
      pending_policy: b.pending,
      pending_policy_sha256: b.pendingSha,
      pending_since: b.pending ? new Date().toISOString() : null,
      threads_username: b.threads_username,
      connected: b.connected,
    };
  }
  async ackPolicy(brandId: string, sha: string) {
    const b = await this.getBrandEntry(brandId);
    if (!b.pending || sha !== b.pendingSha) throw new ApiError(409, "STALE_VIEW", "the proposed policy changed since you loaded it");
    b.policy = b.pending;
    b.policySha = sha;
    b.pending = b.pendingSha = null;
    for (const p of this.store.values()) {
      if (p.brand_id === b.id && (p.status === "DRAFT" || p.status === "APPROVED")) {
        p.lint = lintSegments(p.segments, b.policy, { isMadeWithAi: p.is_made_with_ai });
      }
    }
  }
  async rejectPolicy(brandId: string, sha: string) {
    const b = await this.getBrandEntry(brandId);
    if (!b.pending || sha !== b.pendingSha) throw new ApiError(409, "STALE_VIEW", "no matching pending policy");
    b.pending = b.pendingSha = null;
  }
  private dismissSiblings_(chosen: Post, via: "approve" | "publish_now", at: string): number {
    if (!chosen.candidate_group) return 0;
    let dismissed = 0;
    for (const sib of this.store.values()) {
      if (sib.brand_id === chosen.brand_id && sib.candidate_group === chosen.candidate_group && sib.id !== chosen.id && sib.status === "DRAFT") {
        sib.status = "REVOKED";
        sib.approved_sha256 = sib.approved_by = sib.approved_at = null;
        sib.updated_at = at;
        this.audit_(sib, "post.sibling_revoked", { candidate_group: chosen.candidate_group, chosen_post_id: chosen.id, via });
        dismissed++;
      }
    }
    return dismissed;
  }
  async posts(brandId: string, from: string, to: string) {
    await this.ready;
    return [...this.store.values()]
      .filter((p) => p.brand_id === brandId && p.scheduled_at >= from && p.scheduled_at < to)
      .sort((a, b) => a.scheduled_at.localeCompare(b.scheduled_at) || a.id.localeCompare(b.id))
      .map((p) => this.clone(p));
  }
  async patch(id: string, patch: Patch) {
    const p = await this.get(id);
    const b = await this.getBrandEntry(p.brand_id);
    if (!["DRAFT", "APPROVED", "REVOKED", "FAILED"].includes(p.status)) throw new ApiError(409, "NOT_EDITABLE", `post is ${p.status}`);
    const wasApproved = p.status === "APPROVED";
    const scheduleFrom = p.scheduled_at;
    if (patch.local_date !== undefined || patch.slot !== undefined) {
      const cur = utcToLocal(p.scheduled_at, b.policy.timezone);
      const nextDate = patch.local_date ?? cur.date;
      const nextSlot = patch.slot ?? cur.time;
      let iso: string;
      try {
        iso = slotToUtcIso(nextDate, nextSlot, b.policy.timezone);
      } catch {
        throw new ApiError(400, "BAD_SCHEDULE", "invalid calendar date or slot");
      }
      if (Date.parse(iso) <= Date.now()) throw new ApiError(422, "SCHEDULE_IN_PAST", `schedule ${iso} is in the past`);
      p.scheduled_at = iso;
    } else if (patch.scheduled_at !== undefined) {
      if (Date.parse(patch.scheduled_at) <= Date.now()) throw new ApiError(422, "SCHEDULE_IN_PAST", "schedule is in the past");
      p.scheduled_at = new Date(patch.scheduled_at).toISOString();
    }
    if (patch.segments) p.segments = patch.segments;
    if (patch.is_made_with_ai !== undefined) p.is_made_with_ai = patch.is_made_with_ai;
    if (patch.topic_tag !== undefined) p.topic_tag = patch.topic_tag;
    if (patch.reviewer_note !== undefined) p.reviewer_note = patch.reviewer_note;
    const from = p.content_sha256;
    p.content_sha256 = await canonicalPostHash({ brand_id: p.brand_id, segments: p.segments, is_made_with_ai: p.is_made_with_ai, topic_tag: p.topic_tag });
    p.lint = lintSegments(p.segments, b.policy, { isMadeWithAi: p.is_made_with_ai });
    p.status = "DRAFT";
    p.approved_sha256 = p.approved_by = p.approved_at = null;
    p.updated_at = new Date().toISOString();
    this.audit_(p, wasApproved ? "post.edited_approval_voided" : "post.edited", {
      from,
      to: p.content_sha256,
      schedule_from: scheduleFrom,
      schedule_to: p.scheduled_at,
    });
    return this.clone(p);
  }
  async approve(id: string, sha: string) {
    const p = await this.get(id);
    if (p.status !== "DRAFT") throw new ApiError(409, "NOT_DRAFT", `post is ${p.status}`);
    if (p.content_sha256 !== sha) throw new ApiError(409, "STALE_VIEW", "content changed since you loaded it");
    if (hasBlocking(p.lint)) throw new ApiError(422, "LINT_BLOCKING", "P0 lint findings must be fixed first");
    const at = new Date().toISOString();
    p.status = "APPROVED";
    p.approved_sha256 = sha;
    p.approved_by = this.email;
    p.approved_at = p.updated_at = at;
    const dismissed = this.dismissSiblings_(p, "approve", at);
    this.audit_(p, "post.approved", p.candidate_group ? { candidate_group: p.candidate_group, dismissed_siblings: dismissed } : undefined);
    return this.clone(p);
  }
  async revoke(id: string) {
    const p = await this.get(id);
    if (!["DRAFT", "APPROVED", "FAILED"].includes(p.status)) throw new ApiError(409, "NOT_REVOCABLE", `post is ${p.status}`);
    p.status = "REVOKED";
    p.approved_sha256 = p.approved_by = p.approved_at = null;
    this.audit_(p, "post.revoked");
    return this.clone(p);
  }
  async reopen(id: string) {
    const p = await this.get(id);
    if (!["FAILED", "REVOKED"].includes(p.status)) throw new ApiError(409, "NOT_REOPENABLE", `post is ${p.status}`);
    p.status = "DRAFT";
    this.audit_(p, "post.reopened");
    return this.clone(p);
  }
  /** Offline simulation: same status/hash gates as the server, then a local "published" result (nothing leaves the browser). */
  async publishNow(id: string, sha: string): Promise<PublishNowResult> {
    const p = await this.get(id);
    if (p.status !== "DRAFT" && p.status !== "APPROVED") {
      throw new ApiError(409, "NOT_PUBLISHABLE", `post is ${p.status}; only DRAFT or APPROVED posts can be published now`);
    }
    if (p.content_sha256 !== sha || (p.status === "APPROVED" && p.approved_sha256 !== sha)) {
      throw new ApiError(409, "STALE_VIEW", "content changed since you loaded it");
    }
    if (p.status === "DRAFT" && hasBlocking(p.lint)) throw new ApiError(422, "LINT_BLOCKING", "P0 lint findings must be fixed first");
    const at = new Date().toISOString();
    const from = p.status;
    const dismissed = this.dismissSiblings_(p, "publish_now", at);
    if (from === "DRAFT") {
      p.approved_sha256 = sha;
      p.approved_by = this.email;
      p.approved_at = at;
      this.audit_(p, "post.approved", { via: "publish_now", ...(p.candidate_group ? { candidate_group: p.candidate_group, dismissed_siblings: dismissed } : {}) });
    }
    this.audit_(p, "post.publish_now", { from_status: from, schedule_from: p.scheduled_at, schedule_to: at, ...(dismissed > 0 ? { dismissed_siblings: dismissed } : {}) });
    p.scheduled_at = at;
    p.status = "PUBLISHED";
    p.attempt_count += 1;
    p.published = p.segments.map((_, i) => ({ segment: i, media_id: `demo-${p.id}-${i}`, permalink: null, match: true }));
    p.insights = { media_id: `demo-${p.id}-0`, views: 142, likes: 9, replies: 3, reposts: 2, quotes: 1, shares: 4, fetched_at: at, error: null };
    p.updated_at = at;
    this.audit_(p, "publish.done", { simulated: true });
    return { outcome: { post_id: p.id, result: "PUBLISHED" }, post: this.clone(p) };
  }
  private nativePosts = demoNativePosts();
  private radarMap: Record<string, RadarRunView[]> = demoRadarRuns();
  private webMap: Record<string, WebAnalyticsView> = demoWebAnalytics();

  async insights(brandId: string, days = 30): Promise<InsightsSummary> {
    await this.ready;
    const published = [...this.store.values()].filter(
      (p) => p.brand_id === brandId && (p.status === "PUBLISHED" || p.status === "RECONCILE_MISMATCH"),
    );
    const native = this.nativePosts.filter((n) => n.brand_id === brandId);
    const totals = { views: 0, likes: 0, replies: 0, reposts: 0, quotes: 0, shares: 0 };
    const topHooks: HookRanking[] = [];
    const topicAgg = new Map<string, { posts: number; views: number; engagements: number; scoreSum: number }>();
    let synced = 0;
    let lastSynced: string | null = null;

    const pushRow = (entry: {
      post_id: string | null;
      media_id: string;
      source: PostOrigin;
      scheduled_at: string;
      topic_tag: string | null;
      hook: string;
      permalink: string | null;
      metrics: PostInsights;
    }) => {
      const m = entry.metrics;
      synced++;
      if (!lastSynced || m.fetched_at > lastSynced) lastSynced = m.fetched_at;
      const views = m.views ?? 0;
      const likes = m.likes ?? 0;
      const replies = m.replies ?? 0;
      const reposts = m.reposts ?? 0;
      const quotes = m.quotes ?? 0;
      const shares = m.shares ?? 0;
      const engagements = likes + replies + reposts + quotes + shares;
      totals.views += views;
      totals.likes += likes;
      totals.replies += replies;
      totals.reposts += reposts;
      totals.quotes += quotes;
      totals.shares += shares;
      const score = Math.round((replies * 4 + reposts * 3 + quotes * 3 + shares * 3 + likes + views * 0.02) * 10) / 10;
      topHooks.push({
        ...entry,
        score,
        engagement_rate: views > 0 ? Math.round((engagements / views) * 10000) / 10000 : null,
      });
      const tk = entry.topic_tag ?? "(untagged)";
      const cur = topicAgg.get(tk) ?? { posts: 0, views: 0, engagements: 0, scoreSum: 0 };
      cur.posts += 1;
      cur.views += views;
      cur.engagements += engagements;
      cur.scoreSum += score;
      topicAgg.set(tk, cur);
    };

    for (const p of published) {
      if (!p.insights) continue;
      const hook = (p.segments[0]?.text ?? "").split("\n").find((l) => l.trim())?.trim().slice(0, 180) ?? "";
      pushRow({
        post_id: p.id,
        media_id: p.insights.media_id || `demo-${p.id}-0`,
        source: "threadsgate",
        scheduled_at: p.scheduled_at,
        topic_tag: p.topic_tag,
        hook,
        permalink: p.published[0]?.permalink ?? null,
        metrics: { ...p.insights },
      });
    }

    const nowIso = new Date().toISOString();
    for (const n of native) {
      pushRow({
        post_id: null,
        media_id: n.media_id,
        source: "native",
        scheduled_at: n.published_at,
        topic_tag: n.topic_tag,
        hook: n.hook,
        permalink: n.permalink,
        metrics: {
          media_id: n.media_id,
          views: n.views,
          likes: n.likes,
          replies: n.replies,
          reposts: n.reposts,
          quotes: n.quotes,
          shares: n.shares,
          fetched_at: nowIso,
          error: null,
        },
      });
    }

    topHooks.sort((a, b) => b.score - a.score);
    const byTopic: TopicPerformance[] = [...topicAgg.entries()].map(([topic_tag, v]) => ({
      topic_tag,
      posts: v.posts,
      total_views: v.views,
      total_engagements: v.engagements,
      avg_score: Math.round((v.scoreSum / v.posts) * 10) / 10,
    }));
    return {
      brand_id: brandId,
      days,
      published_posts: published.length + native.length,
      managed_posts: published.length,
      native_posts: native.length,
      synced_posts: synced,
      last_synced_at: lastSynced,
      account: {
        followers_count: brandId === "acme" ? 1280 : 640,
        profile_views_30d: totals.views + 420,
        link_clicks_30d: brandId === "acme" ? 312 : 128,
        updated_at: lastSynced ?? nowIso,
      },
      totals,
      top_hooks: topHooks.slice(0, 10),
      all_posts: topHooks,
      by_topic: byTopic,
    };
  }
  async refreshPostInsights(id: string): Promise<Post> {
    const p = await this.get(id);
    if (p.status !== "PUBLISHED" && p.status !== "RECONCILE_MISMATCH") {
      throw new ApiError(409, "NOT_PUBLISHED", "insights are only available for published posts");
    }
    const at = new Date().toISOString();
    const cur = p.insights ?? { media_id: p.published[0]?.media_id ?? `demo-${p.id}-0`, views: 240, likes: 12, replies: 4, reposts: 2, quotes: 1, shares: 5, fetched_at: at, error: null };
    p.insights = {
      ...cur,
      views: (cur.views ?? 0) + 45,
      likes: (cur.likes ?? 0) + 3,
      replies: (cur.replies ?? 0) + 1,
      fetched_at: at,
      error: null,
    };
    this.audit_(p, "insights.synced", { simulated: true, views: p.insights.views, replies: p.insights.replies });
    return this.clone(p);
  }
  async refreshBrandInsights(brandId: string, days = 30) {
    await this.ready;
    let synced = 0;
    let nativeSynced = 0;
    for (const p of this.store.values()) {
      if (p.brand_id === brandId && (p.status === "PUBLISHED" || p.status === "RECONCILE_MISMATCH")) {
        await this.refreshPostInsights(p.id);
        synced++;
      }
    }
    for (const n of this.nativePosts) {
      if (n.brand_id === brandId) {
        n.views += 28;
        n.likes += 2;
        synced++;
        nativeSynced++;
      }
    }
    return { synced, native_synced: nativeSynced, skipped: 0, failed: 0, summary: await this.insights(brandId, days) };
  }
  private radarRequestsMap: Record<string, RadarDraftRequestView[]> = {};

  async radarRuns(brandId: string): Promise<RadarRunView[]> {
    await this.ready;
    return JSON.parse(JSON.stringify(this.radarMap[brandId] ?? [])) as RadarRunView[];
  }
  async radarRequests(brandId: string): Promise<RadarDraftRequestView[]> {
    await this.ready;
    return JSON.parse(JSON.stringify(this.radarRequestsMap[brandId] ?? [])) as RadarDraftRequestView[];
  }
  async requestRadarDraft(input: RadarDraftRequestInput): Promise<RadarDraftRequestView> {
    await this.ready;
    const list = (this.radarRequestsMap[input.brand_id] ??= []);
    const title = input.topic_title.trim();
    const existing = list.find((r) => r.status === "PENDING" && r.topic_title.trim().toLowerCase() === title.toLowerCase());
    if (existing) return JSON.parse(JSON.stringify(existing)) as RadarDraftRequestView;
    const row: RadarDraftRequestView = {
      id: `rreq_demo_${Date.now().toString(36)}`,
      brand_id: input.brand_id,
      radar_run_id: input.radar_run_id ?? null,
      topic_title: title,
      angle: input.angle?.trim() ?? "",
      market: input.market ?? null,
      source_name: input.source_name ?? null,
      source_url: input.source_url ?? null,
      published_at: input.published_at ?? null,
      human_note: input.human_note?.trim() || null,
      status: "PENDING",
      requested_by: "approver@example.com",
      requested_at: new Date().toISOString(),
      fulfilled_post_id: null,
      fulfilled_at: null,
    };
    list.unshift(row);
    return JSON.parse(JSON.stringify(row)) as RadarDraftRequestView;
  }
  async cancelRadarDraftRequest(id: string): Promise<RadarDraftRequestView> {
    await this.ready;
    for (const list of Object.values(this.radarRequestsMap)) {
      const found = list.find((r) => r.id === id);
      if (found) {
        found.status = "CANCELLED";
        return JSON.parse(JSON.stringify(found)) as RadarDraftRequestView;
      }
    }
    throw new ApiError(404, "REQUEST_NOT_FOUND", `draft request ${id} not found`);
  }
  async webAnalytics(brandId: string, days = 30): Promise<WebAnalyticsView> {
    await this.ready;
    const found = this.webMap[brandId];
    if (found) return JSON.parse(JSON.stringify(found)) as WebAnalyticsView;
    return { brand_id: brandId, window_days: days, configured_url: null, has_token: false, source_mode: null, fetched_at: null, error: null, data: null };
  }
  async configureWebAnalytics(brandId: string, cfg: { web_analytics_url: string; bearer_token?: string }) {
    await this.ready;
    const cur = this.webMap[brandId] ?? {
      brand_id: brandId,
      window_days: 30,
      configured_url: null,
      has_token: false,
      source_mode: "pull" as const,
      fetched_at: new Date().toISOString(),
      error: null,
      data: null,
    };
    cur.configured_url = cfg.web_analytics_url.trim() || null;
    cur.has_token = Boolean(cfg.bearer_token?.trim());
    this.webMap[brandId] = cur;
    return { configured_url: cur.configured_url, has_token: cur.has_token };
  }
  async refreshWebAnalytics(brandId: string, days = 30): Promise<WebAnalyticsView> {
    await this.ready;
    const cur = await this.webAnalytics(brandId, days);
    if (cur.data) {
      cur.data.totals.visits += 7;
      cur.data.totals.tool_uses += 4;
      cur.data.totals.payment_clicks += 1;
      for (const ev of cur.data.by_event) {
        if (ev.category === "visit") ev.count += 7;
        else if (ev.category === "tool") ev.count += 4;
        else if (ev.category === "payment_click") ev.count += 1;
      }
      cur.fetched_at = new Date().toISOString();
      this.webMap[brandId] = cur;
    }
    return cur;
  }
  async audit(id: string) {
    await this.ready;
    return [...(this.log.get(id) ?? [])];
  }
  async putMedia(data: Uint8Array, contentType: string): Promise<UploadedMedia> {
    const ext = sniffImageExt(data);
    if (!ext) throw new ApiError(415, "UNSUPPORTED_MEDIA", "only PNG, JPEG and WebP are accepted");
    const markers = inspectMetadataMarkers(data, ext);
    if (markers.length > 0) throw new ApiError(422, "MEDIA_METADATA", `metadata markers remaining: ${markers.join(", ")}`);
    const sha256 = await sha256Hex(data);
    let binary = "";
    for (let i = 0; i < data.byteLength; i++) binary += String.fromCharCode(data[i]!);
    this.mediaBlobs.set(`${sha256}.${ext}`, `data:${contentType};base64,${btoa(binary)}`);
    return { sha256, ext, bytes: data.byteLength, created: true };
  }
  mediaUrl(m: MediaRef) {
    const cached = this.mediaBlobs.get(`${m.sha256}.${m.ext}`);
    if (cached) return cached;
    const raw = (m.alt_text ?? m.sha256.slice(0, 8)).replace(/[<>&"']/g, "");
    const title = raw.slice(0, 34);
    const key = m.sha256[0] ?? "a";
    const metric =
      key === "a" ? "142 bps" : key === "b" ? "2.1x Hops" : key === "c" ? "SHA-256" : key === "d" ? "90% → 45%" : "3000K";
    const sub =
      key === "a"
        ? "Weekend FX spread delta vs mid-market"
        : key === "b"
          ? "Correspondent wire fee leakage"
          : key === "c"
            ? "Pre-release treasury maker-checker gate"
            : key === "d"
              ? "Seasonal RH wood expansion allowance"
              : "Layered task + ambient studio lighting";
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="720" height="900" viewBox="0 0 720 900"><rect width="720" height="900" fill="#f5f1e8"/><rect x="36" y="36" width="648" height="828" rx="18" fill="#fcfaf5" stroke="#1f1d1a" stroke-width="2.5"/><line x1="76" y1="126" x2="644" y2="126" stroke="#1f1d1a" stroke-width="2"/><text x="76" y="96" font-family="ui-monospace,SFMono-Regular,Menlo,monospace" font-size="20" font-weight="700" letter-spacing="2" fill="#5b554c">THREADSGATE · 4:5 EDITORIAL BRIEF</text><text x="76" y="218" font-family="system-ui,-apple-system,sans-serif" font-size="31" font-weight="800" fill="#181614">${title}</text><rect x="76" y="284" width="568" height="250" rx="14" fill="#181614"/><text x="112" y="420" font-family="ui-monospace,SFMono-Regular,Menlo,monospace" font-size="82" font-weight="800" fill="#f7f3eb">${metric}</text><text x="112" y="484" font-family="system-ui,-apple-system,sans-serif" font-size="23" fill="#c9c2b4">${sub}</text><line x1="76" y1="742" x2="644" y2="742" stroke="#d5cec0" stroke-width="1.5"/><text x="76" y="794" font-family="ui-monospace,SFMono-Regular,Menlo,monospace" font-size="19" fill="#5b554c">0% EXIF/C2PA · Tap card for full-screen view</text></svg>`;
    return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  }
}
