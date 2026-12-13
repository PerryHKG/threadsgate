/**
 * Post-level Threads Insights sync & Top Hooks summary.
 * Uses only the official Meta Threads Graph API (`GET /{media_id}/insights`, `threads_manage_insights`).
 * Read-only summary is exposed to both human checkers and maker agents (e.g. ThreadsRadar)
 * so upstream drafting learns from real engagement without blurring approval separation.
 */
import type { Segment } from "../core/hash";
import type { BrandRow, PostRow, PublishedSegment, Store } from "../store";
import { ThreadsApiError, type MediaInsights } from "../threads/client";
import { HttpError } from "./posts";

export interface PostInsights extends MediaInsights {
  media_id: string;
  fetched_at: string;
  error?: string | null;
}

export interface HookRanking {
  post_id: string;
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

export interface InsightsSummary {
  brand_id: string;
  days: number;
  published_posts: number;
  synced_posts: number;
  last_synced_at: string | null;
  totals: {
    views: number;
    likes: number;
    replies: number;
    reposts: number;
    quotes: number;
    shares: number;
  };
  top_hooks: HookRanking[];
  by_topic: TopicPerformance[];
}

export interface InsightsPort {
  getMediaInsights(mediaId: string, token: string): Promise<MediaInsights>;
}

export interface InsightsDeps {
  store: Store;
  threads: InsightsPort;
  decryptToken(brand: BrandRow): Promise<string>;
  now(): Date;
}

export function parseStoredInsights(raw: string | null | undefined): PostInsights | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<PostInsights>;
    if (!parsed || typeof parsed !== "object" || typeof parsed.fetched_at !== "string") return null;
    const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
    return {
      media_id: typeof parsed.media_id === "string" ? parsed.media_id : "",
      views: num(parsed.views),
      likes: num(parsed.likes),
      replies: num(parsed.replies),
      reposts: num(parsed.reposts),
      quotes: num(parsed.quotes),
      shares: num(parsed.shares),
      fetched_at: parsed.fetched_at,
      error: typeof parsed.error === "string" ? parsed.error : null,
    };
  } catch {
    return null;
  }
}

export function computeEngagementScore(m: MediaInsights): number {
  const views = m.views ?? 0;
  const likes = m.likes ?? 0;
  const replies = m.replies ?? 0;
  const reposts = m.reposts ?? 0;
  const quotes = m.quotes ?? 0;
  const shares = m.shares ?? 0;
  // Weight replies and amplification (reposts/quotes/shares) highest to mirror Meta's Threads distribution signals.
  const raw = replies * 4 + reposts * 3 + quotes * 3 + shares * 3 + likes + views * 0.02;
  return Math.round(raw * 10) / 10;
}

function classifyInsightsError(err: unknown): { code: string; retryable: boolean } {
  if (err instanceof ThreadsApiError) {
    const body = err.body as { error?: { code?: number; error_subcode?: number } } | null;
    const code = body?.error?.code;
    const subcode = body?.error?.error_subcode;
    if (code === 10 || (typeof code === "number" && code >= 200 && code < 300)) {
      return { code: "MISSING_INSIGHTS_SCOPE", retryable: false };
    }
    if (code === 190) return { code: "TOKEN_EXPIRED", retryable: false };
    if (err.status === 404 || (code === 100 && subcode === 33)) {
      return { code: "MEDIA_UNAVAILABLE", retryable: false };
    }
    return { code: err.message.slice(0, 180), retryable: err.retryable };
  }
  return { code: err instanceof Error ? err.message.slice(0, 180) : "INSIGHTS_FETCH_FAILED", retryable: true };
}

function rootMediaIdOf(post: PostRow): string | null {
  try {
    const segs = JSON.parse(post.published_json) as PublishedSegment[];
    const first = segs.find((s) => s.segment === 0) ?? segs[0];
    return first?.media_id ?? null;
  } catch {
    return null;
  }
}

function rootPermalinkOf(post: PostRow): string | null {
  try {
    const segs = JSON.parse(post.published_json) as PublishedSegment[];
    const first = segs.find((s) => s.segment === 0) ?? segs[0];
    return first?.permalink ?? null;
  } catch {
    return null;
  }
}

function hookLineOf(post: PostRow): string {
  try {
    const segs = JSON.parse(post.segments_json) as Segment[];
    const text = segs[0]?.text ?? "";
    const firstLine = text.split("\n").find((l) => l.trim().length > 0) ?? text;
    return firstLine.trim().slice(0, 180);
  } catch {
    return "";
  }
}

async function fetchAndPersistForPost(
  deps: InsightsDeps,
  post: PostRow,
  brand: BrandRow,
  token: string,
  at: string,
): Promise<{ ok: boolean; insights: PostInsights }> {
  const mediaId = rootMediaIdOf(post);
  if (!mediaId) {
    throw new HttpError(409, "NO_MEDIA_ID", "published post has no Threads media_id recorded");
  }
  const prev = parseStoredInsights(post.insights_json);
  try {
    const metrics = await deps.threads.getMediaInsights(mediaId, token);
    const record: PostInsights = { ...metrics, media_id: mediaId, fetched_at: at, error: null };
    await deps.store.updateInsights(post.id, JSON.stringify(record), at);
    return { ok: true, insights: record };
  } catch (err) {
    const classified = classifyInsightsError(err);
    // Preserve last known numeric metrics on transient 429/5xx errors so the UI stays useful.
    const record: PostInsights =
      classified.retryable && prev
        ? { ...prev, fetched_at: at, error: classified.code }
        : {
            media_id: mediaId,
            views: prev?.views ?? null,
            likes: prev?.likes ?? null,
            replies: prev?.replies ?? null,
            reposts: prev?.reposts ?? null,
            quotes: prev?.quotes ?? null,
            shares: prev?.shares ?? null,
            fetched_at: at,
            error: classified.code,
          };
    await deps.store.updateInsights(post.id, JSON.stringify(record), at);
    return { ok: false, insights: record };
  }
}

/** Refresh insights for a single published post (human on-demand refresh). */
export async function syncPostInsights(deps: InsightsDeps, postId: string, actor?: string): Promise<PostRow> {
  const post = await deps.store.getPost(postId);
  if (!post) throw new HttpError(404, "POST_NOT_FOUND", `post ${postId} not found`);
  if (post.status !== "PUBLISHED" && post.status !== "RECONCILE_MISMATCH") {
    throw new HttpError(409, "NOT_PUBLISHED", `post is ${post.status}; insights are only available for published posts`);
  }
  const brand = await deps.store.getBrand(post.brand_id);
  if (!brand) throw new HttpError(404, "BRAND_NOT_FOUND", `brand ${post.brand_id} not registered`);
  if (!brand.token_ciphertext || !brand.token_iv) {
    throw new HttpError(409, "NOT_CONNECTED", "brand is not connected to Threads");
  }
  const token = await deps.decryptToken(brand);
  const at = deps.now().toISOString();
  const res = await fetchAndPersistForPost(deps, post, brand, token, at);
  if (actor) {
    await deps.store.audit({
      brand_id: post.brand_id,
      post_id: post.id,
      actor,
      action: "insights.synced",
      detail: {
        ok: res.ok,
        views: res.insights.views,
        likes: res.insights.likes,
        replies: res.insights.replies,
        reposts: res.insights.reposts,
        error: res.insights.error ?? null,
      },
      at,
    });
  }
  return (await deps.store.getPost(postId))!;
}

/** Refresh insights for recent published posts of one brand, returning counts + updated summary. */
export async function syncBrandInsights(
  deps: InsightsDeps,
  brandId: string,
  opts: { days?: number; limit?: number; minAgeMs?: number; actor?: string } = {},
): Promise<{ synced: number; skipped: number; failed: number; summary: InsightsSummary }> {
  const brand = await deps.store.getBrand(brandId);
  if (!brand) throw new HttpError(404, "BRAND_NOT_FOUND", `brand ${brandId} not registered`);
  if (!brand.token_ciphertext || !brand.token_iv) {
    throw new HttpError(409, "NOT_CONNECTED", "brand is not connected to Threads");
  }
  const days = clampDays(opts.days);
  const limit = Math.min(30, Math.max(1, opts.limit ?? 20));
  const minAgeMs = Math.max(0, opts.minAgeMs ?? 0);
  const now = deps.now();
  const sinceIso = new Date(now.getTime() - days * 86_400_000).toISOString();
  const posts = await deps.store.listPublishedForInsights(brandId, sinceIso, limit);
  const token = await deps.decryptToken(brand);
  const at = now.toISOString();
  let synced = 0;
  let skipped = 0;
  let failed = 0;
  for (const p of posts) {
    if (!rootMediaIdOf(p)) continue;
    if (minAgeMs > 0 && p.insights_updated_at) {
      const prevMs = Date.parse(p.insights_updated_at);
      if (!Number.isNaN(prevMs) && now.getTime() - prevMs < minAgeMs) {
        skipped++;
        continue;
      }
    }
    const r = await fetchAndPersistForPost(deps, p, brand, token, at);
    if (r.ok) synced++;
    else failed++;
    // Stop early if Meta reports a brand-wide permission or expired-token error.
    if (r.insights.error === "MISSING_INSIGHTS_SCOPE" || r.insights.error === "TOKEN_EXPIRED") break;
  }
  if (opts.actor) {
    await deps.store.audit({
      brand_id: brandId,
      post_id: null,
      actor: opts.actor,
      action: "insights.brand_synced",
      detail: { days, synced, skipped, failed },
      at,
    });
  }
  const summary = await buildInsightsSummary(deps.store, brandId, days, now);
  return { synced, skipped, failed, summary };
}

/** Scheduled cron refresh across all connected brands (oldest-synced posts prioritized first). */
export async function syncRecentInsights(
  deps: InsightsDeps,
  opts: { days?: number; limit?: number } = {},
): Promise<{ checked: number; synced: number; failed: number }> {
  const days = clampDays(opts.days);
  const limit = Math.min(30, Math.max(1, opts.limit ?? 20));
  const now = deps.now();
  const sinceIso = new Date(now.getTime() - days * 86_400_000).toISOString();
  const posts = await deps.store.listPublishedForInsights(null, sinceIso, limit);
  const at = now.toISOString();
  const brandCache = new Map<string, { brand: BrandRow; token: string | null; halted: boolean }>();
  let checked = 0;
  let synced = 0;
  let failed = 0;

  for (const p of posts) {
    if (!rootMediaIdOf(p)) continue;
    let entry = brandCache.get(p.brand_id);
    if (!entry) {
      const brand = await deps.store.getBrand(p.brand_id);
      if (!brand || !brand.token_ciphertext || !brand.token_iv) {
        entry = { brand: brand!, token: null, halted: true };
      } else {
        try {
          entry = { brand, token: await deps.decryptToken(brand), halted: false };
        } catch {
          entry = { brand, token: null, halted: true };
        }
      }
      brandCache.set(p.brand_id, entry);
    }
    if (entry.halted || !entry.token) continue;
    checked++;
    const r = await fetchAndPersistForPost(deps, p, entry.brand, entry.token, at);
    if (r.ok) synced++;
    else failed++;
    if (r.insights.error === "MISSING_INSIGHTS_SCOPE" || r.insights.error === "TOKEN_EXPIRED") {
      entry.halted = true;
    }
  }
  return { checked, synced, failed };
}

export function clampDays(days?: number): number {
  if (typeof days !== "number" || !Number.isFinite(days)) return 30;
  return Math.min(90, Math.max(1, Math.round(days)));
}

/** Build an aggregate brand scoreboard + ranked Top Hooks export for UI and upstream agents. */
export async function buildInsightsSummary(
  store: Store,
  brandId: string,
  daysInput = 30,
  now = new Date(),
): Promise<InsightsSummary> {
  const brand = await store.getBrand(brandId);
  if (!brand) throw new HttpError(404, "BRAND_NOT_FOUND", `brand ${brandId} not registered`);
  const days = clampDays(daysInput);
  const sinceIso = new Date(now.getTime() - days * 86_400_000).toISOString();
  const posts = await store.listPublishedForInsights(brandId, sinceIso, 200);

  const totals = { views: 0, likes: 0, replies: 0, reposts: 0, quotes: 0, shares: 0 };
  const ranked: HookRanking[] = [];
  const topicAgg = new Map<string, { posts: number; views: number; engagements: number; scoreSum: number }>();
  let syncedPosts = 0;
  let lastSyncedAt: string | null = null;

  for (const p of posts) {
    const m = parseStoredInsights(p.insights_json);
    if (!m) continue;
    const hasNumeric = [m.views, m.likes, m.replies, m.reposts, m.quotes, m.shares].some((x) => x !== null);
    if (!hasNumeric) continue;
    syncedPosts++;
    if (!lastSyncedAt || m.fetched_at > lastSyncedAt) lastSyncedAt = m.fetched_at;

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

    const score = computeEngagementScore(m);
    const engagementRate = views > 0 ? Math.round((engagements / views) * 10000) / 10000 : null;
    ranked.push({
      post_id: p.id,
      scheduled_at: p.scheduled_at,
      topic_tag: p.topic_tag,
      hook: hookLineOf(p),
      permalink: rootPermalinkOf(p),
      score,
      engagement_rate: engagementRate,
      metrics: m,
    });

    const topicKey = p.topic_tag ?? "(untagged)";
    const cur = topicAgg.get(topicKey) ?? { posts: 0, views: 0, engagements: 0, scoreSum: 0 };
    cur.posts += 1;
    cur.views += views;
    cur.engagements += engagements;
    cur.scoreSum += score;
    topicAgg.set(topicKey, cur);
  }

  ranked.sort((a, b) => b.score - a.score || (b.metrics.views ?? 0) - (a.metrics.views ?? 0) || b.scheduled_at.localeCompare(a.scheduled_at));

  const byTopic: TopicPerformance[] = [...topicAgg.entries()]
    .map(([topic_tag, v]) => ({
      topic_tag,
      posts: v.posts,
      total_views: v.views,
      total_engagements: v.engagements,
      avg_score: Math.round((v.scoreSum / v.posts) * 10) / 10,
    }))
    .sort((a, b) => b.avg_score - a.avg_score || b.total_views - a.total_views);

  return {
    brand_id: brandId,
    days,
    published_posts: posts.length,
    synced_posts: syncedPosts,
    last_synced_at: lastSyncedAt,
    totals,
    top_hooks: ranked.slice(0, 10),
    by_topic: byTopic,
  };
}
