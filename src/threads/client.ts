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
