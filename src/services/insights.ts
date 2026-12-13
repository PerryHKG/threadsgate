/**
 * Full-account Threads Insights sync & Top Hooks summary.
 * Uses only official Meta Threads Graph API surfaces:
 *   - `GET /{user_id}/threads` (`threads_basic`) — discovers ALL original posts on the account (native + threadsgate)
 *   - `GET /{media_id}/insights` (`threads_manage_insights`) — per-post views/likes/replies/reposts/quotes/shares
 *   - `GET /{user_id}/threads_insights` (`threads_manage_insights`) — account followers_count, 30d views & link clicks
 *
 * Native posts live in `account_posts`, keeping the Maker-Checker `posts` audit ledger strictly pure.
 */
import type { Segment } from "../core/hash";
import type { AccountPostRow, BrandRow, PostRow, PublishedSegment, Store } from "../store";
import { ThreadsApiError, type MediaInsights, type UserInsights, type UserThreadItem } from "../threads/client";
import { HttpError } from "./posts";

export interface PostInsights extends MediaInsights {
  media_id: string;
  fetched_at: string;
  error?: string | null;
}

export type PostOrigin = "threadsgate" | "native";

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

export interface InsightsPort {
  getMediaInsights(mediaId: string, token: string): Promise<MediaInsights>;
  listUserThreads?(userId: string, token: string, opts?: { sinceUnix?: number; limit?: number }): Promise<UserThreadItem[]>;
  getUserInsights?(userId: string, token: string, opts?: { sinceUnix?: number; untilUnix?: number }): Promise<UserInsights>;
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

function firstLine(text: string): string {
  const line = text.split("\n").find((l) => l.trim().length > 0) ?? text;
  return line.trim().slice(0, 180);
}

function hookLineOf(post: PostRow): string {
  try {
    const segs = JSON.parse(post.segments_json) as Segment[];
    return firstLine(segs[0]?.text ?? "");
  } catch {
    return "";
  }
}

function normalizeIsoTimestamp(raw: string | undefined, fallback: string): string {
  if (!raw) return fallback;
  const ms = Date.parse(raw);
  return Number.isNaN(ms) ? fallback : new Date(ms).toISOString();
}

async function fetchMediaInsightsSafe(
  deps: InsightsDeps,
  mediaId: string,
  prev: PostInsights | null,
  token: string,
  at: string,
): Promise<{ ok: boolean; insights: PostInsights }> {
  try {
    const metrics = await deps.threads.getMediaInsights(mediaId, token);
    return { ok: true, insights: { ...metrics, media_id: mediaId, fetched_at: at, error: null } };
  } catch (err) {
    const classified = classifyInsightsError(err);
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
    return { ok: false, insights: record };
  }
}

async function fetchAndPersistForPost(
  deps: InsightsDeps,
  post: PostRow,
  token: string,
  at: string,
): Promise<{ ok: boolean; insights: PostInsights }> {
  const mediaId = rootMediaIdOf(post);
  if (!mediaId) {
    throw new HttpError(409, "NO_MEDIA_ID", "published post has no Threads media_id recorded");
  }
  const prev = parseStoredInsights(post.insights_json);
  const res = await fetchMediaInsightsSafe(deps, mediaId, prev, token, at);
  const serialized = JSON.stringify(res.insights);
  await deps.store.updateInsights(post.id, serialized, at);
  await deps.store.upsertAccountPost({
    brand_id: post.brand_id,
    media_id: mediaId,
    managed_post_id: post.id,
    source: "threadsgate",
    media_type: null,
    text: hookLineOf(post),
    topic_tag: post.topic_tag,
    permalink: rootPermalinkOf(post),
    published_at: post.scheduled_at,
    insights_json: serialized,
    insights_updated_at: at,
    synced_at: at,
  });
  return res;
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
  const res = await fetchAndPersistForPost(deps, post, token, at);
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

/**
 * Full-account brand insights refresh:
 *  1. Syncs recent threadsgate-managed published posts.
 *  2. Discovers ALL original Threads posts on the account (including native phone posts) via `GET /{user_id}/threads`
 *     and fetches per-post insights for newly discovered / stale native posts.
 *  3. Fetches account-level profile metrics (`followers_count`, 30d views, link clicks) via `GET /{user_id}/threads_insights`.
 */
export async function syncBrandInsights(
  deps: InsightsDeps,
  brandId: string,
  opts: { days?: number; limit?: number; minAgeMs?: number; actor?: string } = {},
): Promise<{ synced: number; native_synced: number; skipped: number; failed: number; summary: InsightsSummary }> {
  const brand = await deps.store.getBrand(brandId);
  if (!brand) throw new HttpError(404, "BRAND_NOT_FOUND", `brand ${brandId} not registered`);
  if (!brand.token_ciphertext || !brand.token_iv) {
    throw new HttpError(409, "NOT_CONNECTED", "brand is not connected to Threads");
  }
  const days = clampDays(opts.days);
  const limit = Math.min(40, Math.max(1, opts.limit ?? 30));
  const minAgeMs = Math.max(0, opts.minAgeMs ?? 0);
  const now = deps.now();
  const sinceMs = now.getTime() - days * 86_400_000;
  const sinceIso = new Date(sinceMs).toISOString();
  const sinceUnix = Math.floor(sinceMs / 1000);
  const untilUnix = Math.floor(now.getTime() / 1000);

  const managedPosts = await deps.store.listPublishedForInsights(brandId, sinceIso, 100);
  const managedByMedia = new Map<string, PostRow>();
  for (const p of managedPosts) {
    const mid = rootMediaIdOf(p);
    if (mid) managedByMedia.set(mid, p);
  }

  const token = await deps.decryptToken(brand);
  const at = now.toISOString();
  let synced = 0;
  let nativeSynced = 0;
  let skipped = 0;
  let failed = 0;
  let halted = false;

  // Step 1: Sync threadsgate-managed posts first
  for (const p of managedPosts.slice(0, limit)) {
    if (!rootMediaIdOf(p)) continue;
    if (minAgeMs > 0 && p.insights_updated_at) {
      const prevMs = Date.parse(p.insights_updated_at);
      if (!Number.isNaN(prevMs) && now.getTime() - prevMs < minAgeMs) {
        skipped++;
        continue;
      }
    }
    const r = await fetchAndPersistForPost(deps, p, token, at);
    if (r.ok) synced++;
    else failed++;
    if (r.insights.error === "MISSING_INSIGHTS_SCOPE" || r.insights.error === "TOKEN_EXPIRED") {
      halted = true;
      break;
    }
  }

  // Step 2: Discover ALL original posts on the connected Threads account (including native/manual phone posts)
  const existingAccountRows = await deps.store.listAccountPosts(brandId, sinceIso, 200);
  const existingByMedia = new Map<string, AccountPostRow>(existingAccountRows.map((r) => [r.media_id, r]));
  const userId = brand.threads_user_id || "me";

  if (!halted && deps.threads.listUserThreads) {
    try {
      const liveItems = await deps.threads.listUserThreads(userId, token, { sinceUnix, limit: Math.min(50, limit + 15) });
      let nativeBudget = Math.max(10, limit - synced);
      for (const item of liveItems) {
        const managed = managedByMedia.get(item.id) ?? null;
        const publishedAt = normalizeIsoTimestamp(item.timestamp, at);
        if (publishedAt < sinceIso) continue;

        if (managed) {
          // Enrich existing account_posts row with live text / permalink / media_type from Meta
          const existing = existingByMedia.get(item.id);
          await deps.store.upsertAccountPost({
            brand_id: brandId,
            media_id: item.id,
            managed_post_id: managed.id,
            source: "threadsgate",
            media_type: item.media_type ?? existing?.media_type ?? null,
            text: item.text ?? existing?.text ?? hookLineOf(managed),
            topic_tag: item.topic_tag ?? managed.topic_tag ?? existing?.topic_tag ?? null,
            permalink: item.permalink ?? rootPermalinkOf(managed) ?? existing?.permalink ?? null,
            published_at: publishedAt,
            insights_json: managed.insights_json ?? existing?.insights_json ?? null,
            insights_updated_at: managed.insights_updated_at ?? existing?.insights_updated_at ?? null,
            synced_at: at,
          });
          continue;
        }

        // Native post authored outside threadsgate (e.g. directly from phone app)
        const existing = existingByMedia.get(item.id);
        const prevInsights = parseStoredInsights(existing?.insights_json);
        const isFresh =
          minAgeMs > 0 &&
          existing?.insights_updated_at &&
          !Number.isNaN(Date.parse(existing.insights_updated_at)) &&
          now.getTime() - Date.parse(existing.insights_updated_at) < minAgeMs;

        if (isFresh || nativeBudget <= 0) {
          await deps.store.upsertAccountPost({
            brand_id: brandId,
            media_id: item.id,
            managed_post_id: null,
            source: "native",
            media_type: item.media_type ?? existing?.media_type ?? null,
            text: item.text ?? existing?.text ?? "",
            topic_tag: item.topic_tag ?? existing?.topic_tag ?? null,
            permalink: item.permalink ?? existing?.permalink ?? null,
            published_at: publishedAt,
            insights_json: existing?.insights_json ?? null,
            insights_updated_at: existing?.insights_updated_at ?? null,
            synced_at: at,
          });
          if (isFresh) skipped++;
          continue;
        }

        nativeBudget--;
        const r = await fetchMediaInsightsSafe(deps, item.id, prevInsights, token, at);
        await deps.store.upsertAccountPost({
          brand_id: brandId,
          media_id: item.id,
          managed_post_id: null,
          source: "native",
          media_type: item.media_type ?? null,
          text: item.text ?? "",
          topic_tag: item.topic_tag ?? null,
          permalink: item.permalink ?? null,
          published_at: publishedAt,
          insights_json: JSON.stringify(r.insights),
          insights_updated_at: at,
          synced_at: at,
        });
        if (r.ok) {
          synced++;
          nativeSynced++;
        } else {
          failed++;
        }
        if (r.insights.error === "MISSING_INSIGHTS_SCOPE" || r.insights.error === "TOKEN_EXPIRED") {
          halted = true;
          break;
        }
      }
    } catch {
      // Non-fatal: keep managed insights intact even if /threads list hits transient issue
    }
  }

  // Step 3: Account-level profile metrics (followers_count, 30d views, link clicks)
  if (!halted && deps.threads.getUserInsights) {
    try {
      const userMetrics = await deps.threads.getUserInsights(userId, token, { sinceUnix, untilUnix });
      await deps.store.upsertAccountProfile({
        brand_id: brandId,
        followers_count: userMetrics.followers_count,
        profile_views_30d: userMetrics.views,
        link_clicks_30d: userMetrics.clicks,
        raw_json: JSON.stringify(userMetrics),
        updated_at: at,
      });
    } catch {
      // Best-effort
    }
  }

  if (opts.actor) {
    await deps.store.audit({
      brand_id: brandId,
      post_id: null,
      actor: opts.actor,
      action: "insights.brand_synced",
      detail: { days, synced, native_synced: nativeSynced, skipped, failed },
      at,
    });
  }
  const summary = await buildInsightsSummary(deps.store, brandId, days, now);
  return { synced, native_synced: nativeSynced, skipped, failed, summary };
}

/** Scheduled cron refresh across all connected brands (managed + native full-account monitoring). */
export async function syncRecentInsights(
  deps: InsightsDeps,
  opts: { days?: number; limit?: number } = {},
): Promise<{ checked: number; synced: number; native_synced: number; failed: number }> {
  const days = clampDays(opts.days);
  const limit = Math.min(30, Math.max(1, opts.limit ?? 20));
  const brands = await deps.store.listConnectedBrands();
  let checked = 0;
  let synced = 0;
  let nativeSynced = 0;
  let failed = 0;

  for (const b of brands) {
    if (!b.token_ciphertext || !b.token_iv) continue;
    checked++;
    try {
      const r = await syncBrandInsights(deps, b.id, { days, limit, minAgeMs: 30 * 60_000 });
      synced += r.synced;
      nativeSynced += r.native_synced;
      failed += r.failed;
    } catch {
      failed++;
    }
  }
  return { checked, synced, native_synced: nativeSynced, failed };
}

export function clampDays(days?: number): number {
  if (typeof days !== "number" || !Number.isFinite(days)) return 30;
  return Math.min(90, Math.max(1, Math.round(days)));
}

/** Build an aggregate brand scoreboard + ranked Top Hooks across BOTH threadsgate and native posts. */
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

  const [managedPosts, accountPosts, profile] = await Promise.all([
    store.listPublishedForInsights(brandId, sinceIso, 200),
    store.listAccountPosts(brandId, sinceIso, 200),
    store.getAccountProfile(brandId),
  ]);

  // Deduplicate by media_id, preferring `threadsgate` origin when both records exist.
  interface MergedRecord {
    media_id: string;
    post_id: string | null;
    source: PostOrigin;
    scheduled_at: string;
    topic_tag: string | null;
    hook: string;
    permalink: string | null;
    insights: PostInsights | null;
  }

  const byMedia = new Map<string, MergedRecord>();

  for (const ap of accountPosts) {
    byMedia.set(ap.media_id, {
      media_id: ap.media_id,
      post_id: ap.managed_post_id,
      source: ap.source,
      scheduled_at: ap.published_at,
      topic_tag: ap.topic_tag,
      hook: firstLine(ap.text),
      permalink: ap.permalink,
      insights: parseStoredInsights(ap.insights_json),
    });
  }

  for (const p of managedPosts) {
    const mid = rootMediaIdOf(p) ?? `managed:${p.id}`;
    const existing = byMedia.get(mid);
    const managedInsights = parseStoredInsights(p.insights_json);
    const bestInsights =
      managedInsights && (!existing?.insights || managedInsights.fetched_at >= existing.insights.fetched_at)
        ? managedInsights
        : existing?.insights ?? managedInsights;
    byMedia.set(mid, {
      media_id: mid,
      post_id: p.id,
      source: "threadsgate",
      scheduled_at: existing?.scheduled_at ?? p.scheduled_at,
      topic_tag: p.topic_tag ?? existing?.topic_tag ?? null,
      hook: hookLineOf(p) || existing?.hook || "",
      permalink: rootPermalinkOf(p) ?? existing?.permalink ?? null,
      insights: bestInsights,
    });
  }

  const totals = { views: 0, likes: 0, replies: 0, reposts: 0, quotes: 0, shares: 0 };
  const ranked: HookRanking[] = [];
  const topicAgg = new Map<string, { posts: number; views: number; engagements: number; scoreSum: number }>();
  let managedCount = 0;
  let nativeCount = 0;
  let syncedPosts = 0;
  let lastSyncedAt: string | null = null;

  for (const rec of byMedia.values()) {
    if (rec.source === "threadsgate") managedCount++;
    else nativeCount++;

    const m = rec.insights;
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
      post_id: rec.post_id,
      media_id: rec.media_id,
      source: rec.source,
      scheduled_at: rec.scheduled_at,
      topic_tag: rec.topic_tag,
      hook: rec.hook,
      permalink: rec.permalink,
      score,
      engagement_rate: engagementRate,
      metrics: m,
    });

    const topicKey = rec.topic_tag ?? "(untagged)";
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
    published_posts: byMedia.size,
    managed_posts: managedCount,
    native_posts: nativeCount,
    synced_posts: syncedPosts,
    last_synced_at: lastSyncedAt,
    account: {
      followers_count: profile?.followers_count ?? null,
      profile_views_30d: profile?.profile_views_30d ?? null,
      link_clicks_30d: profile?.link_clicks_30d ?? null,
      updated_at: profile?.updated_at ?? null,
    },
    totals,
    top_hooks: ranked.slice(0, 10),
    all_posts: ranked,
    by_topic: byTopic,
  };
}
