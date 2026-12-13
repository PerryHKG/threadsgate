/**
 * Thin, typed wrapper over the official Threads Graph API.
 * Docs: https://developers.facebook.com/documentation/threads
 * `fetcher` is injectable so the publisher can be tested without network access.
 */

export class ThreadsApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly retryable: boolean,
    readonly body: unknown,
  ) {
    super(message);
  }
}

export interface ThreadsConfig {
  graphBase: string; // https://graph.threads.com/v1.0
  oauthBase: string; // https://graph.threads.com
  appId: string;
  appSecret: string;
}

export type ContainerStatus = "IN_PROGRESS" | "FINISHED" | "PUBLISHED" | "ERROR" | "EXPIRED";

export interface CreateContainerParams {
  media_type: "TEXT" | "IMAGE" | "CAROUSEL";
  text?: string;
  image_url?: string;
  alt_text?: string;
  is_carousel_item?: boolean;
  children?: string[];
  reply_to_id?: string;
  topic_tag?: string;
  is_made_with_ai?: boolean;
}

export interface MediaInsights {
  views: number | null;
  likes: number | null;
  replies: number | null;
  reposts: number | null;
  quotes: number | null;
  shares: number | null;
}

export interface UserThreadItem {
  id: string;
  media_type?: string;
  text?: string;
  timestamp?: string;
  permalink?: string;
  shortcode?: string;
  topic_tag?: string;
  is_quote_post?: boolean;
}

export interface UserInsights {
  followers_count: number | null;
  views: number | null;
  clicks: number | null;
}

const INSIGHT_KEYS = ["views", "likes", "replies", "reposts", "quotes", "shares"] as const;
const INSIGHT_METRIC_TIERS = [
  "views,likes,replies,reposts,quotes,shares",
  "views,likes,replies,reposts,quotes",
  "likes,replies,reposts,quotes",
] as const;

const USER_THREADS_FIELDS_TIERS = [
  "id,media_type,text,timestamp,permalink,shortcode,topic_tag,is_quote_post",
  "id,media_type,text,timestamp,permalink,shortcode,is_quote_post",
  "id,media_type,text,timestamp,permalink",
] as const;

type RawInsightEntry = {
  name?: string;
  values?: Array<{ value?: unknown }>;
  total_value?: { value?: unknown };
};

export function parseMediaInsightsResponse(raw: { data?: RawInsightEntry[] } | null | undefined): MediaInsights {
  const out: MediaInsights = { views: null, likes: null, replies: null, reposts: null, quotes: null, shares: null };
  if (!raw || !Array.isArray(raw.data)) return out;
  for (const item of raw.data) {
    if (!item || typeof item.name !== "string") continue;
    if (!(INSIGHT_KEYS as readonly string[]).includes(item.name)) continue;
    const v =
      typeof item.values?.[0]?.value === "number"
        ? item.values[0].value
        : typeof item.total_value?.value === "number"
          ? item.total_value.value
          : null;
    if (v !== null && Number.isFinite(v)) {
      out[item.name as keyof MediaInsights] = v;
    }
  }
  return out;
}

export function parseUserInsightsResponse(raw: { data?: RawInsightEntry[] } | null | undefined): Partial<UserInsights> {
  const out: Partial<UserInsights> = {};
  if (!raw || !Array.isArray(raw.data)) return out;
  for (const item of raw.data) {
    if (!item || typeof item.name !== "string") continue;
    if (item.name !== "followers_count" && item.name !== "views" && item.name !== "clicks") continue;
    let val: number | null = null;
    if (typeof item.total_value?.value === "number" && Number.isFinite(item.total_value.value)) {
      val = item.total_value.value;
    } else if (Array.isArray(item.values) && item.values.length > 0) {
      let sum = 0;
      let any = false;
      for (const pt of item.values) {
        if (typeof pt?.value === "number" && Number.isFinite(pt.value)) {
          sum += pt.value;
          any = true;
        }
      }
      if (any) val = item.name === "followers_count" ? (item.values[item.values.length - 1]?.value as number) : sum;
    }
    if (val !== null) out[item.name] = val;
  }
  return out;
}

function metaErrorCode(body: unknown): number | null {
  const code = (body as { error?: { code?: unknown } } | null)?.error?.code;
  return typeof code === "number" ? code : null;
}

export class ThreadsClient {
  constructor(
    private readonly cfg: ThreadsConfig,
    private readonly fetcher: typeof fetch = (input, init) => fetch(input, init),
  ) {}

  private async call<T>(url: string, init?: RequestInit): Promise<T> {
    const fetcher = this.fetcher;
    const res = await fetcher(url, init);
    let body: unknown = null;
    try {
      body = await res.json();
    } catch {
      body = null;
    }
    if (!res.ok) {
      const msg =
        (body as { error?: { message?: string }; error_message?: string } | null)?.error?.message ??
        (body as { error_message?: string } | null)?.error_message ??
        `HTTP ${res.status}`;
      const retryable = res.status === 429 || res.status >= 500;
      throw new ThreadsApiError(`Threads API: ${msg}`, res.status, retryable, body);
    }
    return body as T;
  }

  private form(params: Record<string, string | boolean | undefined>): URLSearchParams {
    const f = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) {
      if (v !== undefined) f.set(k, String(v));
    }
    return f;
  }

  async createContainer(userId: string, token: string, p: CreateContainerParams): Promise<string> {
    const body = this.form({
      media_type: p.media_type,
      text: p.text,
      image_url: p.image_url,
      alt_text: p.alt_text,
      is_carousel_item: p.is_carousel_item,
      children: p.children?.join(","),
      reply_to_id: p.reply_to_id,
      topic_tag: p.topic_tag,
      is_made_with_ai: p.is_made_with_ai ? true : undefined,
      access_token: token,
    });
    const r = await this.call<{ id: string }>(`${this.cfg.graphBase}/${encodeURIComponent(userId)}/threads`, {
      method: "POST",
      body,
    });
    return r.id;
  }

  async containerStatus(containerId: string, token: string): Promise<{ status: ContainerStatus; error_message?: string }> {
    const q = new URLSearchParams({ fields: "status,error_message", access_token: token });
    return this.call(`${this.cfg.graphBase}/${encodeURIComponent(containerId)}?${q}`);
  }

  async publish(userId: string, token: string, creationId: string): Promise<string> {
    const body = this.form({ creation_id: creationId, access_token: token });
    const r = await this.call<{ id: string }>(`${this.cfg.graphBase}/${encodeURIComponent(userId)}/threads_publish`, {
      method: "POST",
      body,
    });
    return r.id;
  }

  async getMedia(mediaId: string, token: string): Promise<{ id: string; text?: string; permalink?: string; timestamp?: string }> {
    const q = new URLSearchParams({ fields: "id,text,permalink,timestamp", access_token: token });
    return this.call(`${this.cfg.graphBase}/${encodeURIComponent(mediaId)}?${q}`);
  }

  /**
   * Retrieve all top-level posts authored by the connected Threads account (`threads_basic`),
   * including native posts published outside threadsgate. Automatically excludes REPOST_FACADE items.
   */
  async listUserThreads(
    userId: string,
    token: string,
    opts: { sinceUnix?: number; limit?: number } = {},
  ): Promise<UserThreadItem[]> {
    const limit = Math.min(100, Math.max(1, opts.limit ?? 50));
    let lastErr: unknown;
    for (let i = 0; i < USER_THREADS_FIELDS_TIERS.length; i++) {
      const q = new URLSearchParams({
        fields: USER_THREADS_FIELDS_TIERS[i]!,
        limit: String(limit),
        access_token: token,
      });
      if (typeof opts.sinceUnix === "number" && Number.isFinite(opts.sinceUnix) && opts.sinceUnix > 1712991600) {
        q.set("since", String(Math.floor(opts.sinceUnix)));
      }
      try {
        const raw = await this.call<{ data?: UserThreadItem[] }>(
          `${this.cfg.graphBase}/${encodeURIComponent(userId)}/threads?${q}`,
        );
        const items = Array.isArray(raw?.data) ? raw.data : [];
        return items.filter((it) => it && typeof it.id === "string" && it.media_type !== "REPOST_FACADE");
      } catch (err) {
        lastErr = err;
        if (!(err instanceof ThreadsApiError)) throw err;
        const code = metaErrorCode(err.body);
        const isAuthOrPerm = code === 10 || code === 190 || (code !== null && code >= 200 && code < 300);
        if (err.status !== 400 || isAuthOrPerm || i === USER_THREADS_FIELDS_TIERS.length - 1) throw err;
      }
    }
    throw lastErr;
  }

  /**
   * Fetch account-level insights (`threads_manage_insights`):
   * - `followers_count` (must NOT include since/until per Meta docs)
   * - `views` & `clicks` over the requested window (degrades cleanly if unsupported).
   */
  async getUserInsights(
    userId: string,
    token: string,
    opts: { sinceUnix?: number; untilUnix?: number } = {},
  ): Promise<UserInsights> {
    const out: UserInsights = { followers_count: null, views: null, clicks: null };
    try {
      const q = new URLSearchParams({ metric: "followers_count", access_token: token });
      const raw = await this.call<{ data?: RawInsightEntry[] }>(
        `${this.cfg.graphBase}/${encodeURIComponent(userId)}/threads_insights?${q}`,
      );
      const parsed = parseUserInsightsResponse(raw);
      if (parsed.followers_count !== undefined) out.followers_count = parsed.followers_count;
    } catch {
      // Best-effort: follower count is optional
    }
    const metricTiers = ["views,clicks", "views"];
    for (const metric of metricTiers) {
      try {
        const q = new URLSearchParams({ metric, access_token: token });
        if (typeof opts.sinceUnix === "number" && opts.sinceUnix >= 1712991600) {
          q.set("since", String(Math.floor(opts.sinceUnix)));
        }
        if (typeof opts.untilUnix === "number" && opts.untilUnix >= 1712991600) {
          q.set("until", String(Math.floor(opts.untilUnix)));
        }
        const raw = await this.call<{ data?: RawInsightEntry[] }>(
          `${this.cfg.graphBase}/${encodeURIComponent(userId)}/threads_insights?${q}`,
        );
        const parsed = parseUserInsightsResponse(raw);
        if (parsed.views !== undefined) out.views = parsed.views;
        if (parsed.clicks !== undefined) out.clicks = parsed.clicks;
        break;
      } catch (err) {
        if (!(err instanceof ThreadsApiError) || err.status !== 400) break;
      }
    }
    return out;
  }

  /**
   * Fetch post-level insights via official Meta Threads Graph API (`threads_manage_insights`).
   * Gracefully falls back if an in-development metric (`shares` or `views`) is rejected with HTTP 400.
   */
  async getMediaInsights(mediaId: string, token: string): Promise<MediaInsights> {
    let lastErr: unknown;
    for (let i = 0; i < INSIGHT_METRIC_TIERS.length; i++) {
      const metric = INSIGHT_METRIC_TIERS[i]!;
      const q = new URLSearchParams({ metric, access_token: token });
      try {
        const raw = await this.call<{ data?: RawInsightEntry[] }>(
          `${this.cfg.graphBase}/${encodeURIComponent(mediaId)}/insights?${q}`,
        );
        return parseMediaInsightsResponse(raw);
      } catch (err) {
        lastErr = err;
        if (!(err instanceof ThreadsApiError)) throw err;
        const code = metaErrorCode(err.body);
        const isAuthOrPerm = code === 10 || code === 190 || (code !== null && code >= 200 && code < 300);
        if (err.status !== 400 || isAuthOrPerm || i === INSIGHT_METRIC_TIERS.length - 1) throw err;
      }
    }
    throw lastErr;
  }

  async me(token: string): Promise<{ id: string; username?: string }> {
    const q = new URLSearchParams({ fields: "id,username", access_token: token });
    return this.call(`${this.cfg.graphBase}/me?${q}`);
  }

  /** Authorization code -> short-lived token (1h). */
  async exchangeCode(code: string, redirectUri: string): Promise<{ access_token: string; user_id: number | string }> {
    const body = this.form({
      client_id: this.cfg.appId,
      client_secret: this.cfg.appSecret,
      grant_type: "authorization_code",
      redirect_uri: redirectUri,
      code,
    });
    return this.call(`${this.cfg.oauthBase}/oauth/access_token`, { method: "POST", body });
  }

  /** Short-lived -> long-lived token (60 days). Server-side only (uses app secret). */
  async exchangeLongLived(shortToken: string): Promise<{ access_token: string; expires_in: number }> {
    const q = new URLSearchParams({
      grant_type: "th_exchange_token",
      client_secret: this.cfg.appSecret,
      access_token: shortToken,
    });
    return this.call(`${this.cfg.oauthBase}/access_token?${q}`);
  }

  /** Refresh a long-lived token (must be >= 24h old and unexpired). */
  async refreshLongLived(token: string): Promise<{ access_token: string; expires_in: number }> {
    const q = new URLSearchParams({ grant_type: "th_refresh_token", access_token: token });
    return this.call(`${this.cfg.oauthBase}/refresh_access_token?${q}`);
  }
}
