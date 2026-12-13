/**
 * threadsgate Worker entrypoint.
 *
 * Route zones (enforce the same split in Cloudflare Access):
 *   /api/agent/*  Bearer AGENT_API_KEY (maker)         — Access: bypass
 *   /api/human/*  Cloudflare Access JWT (checker)      — Access: protected
 *   /oauth/*      Cloudflare Access JWT (checker)      — Access: protected
 *   /media/*      public, content-addressed (Threads fetches images here) — Access: bypass
 *   /demo/*       public offline simulator demo (in-browser data only)  — Access: bypass
 *   /healthz      public
 */
import type { Env } from "./env";
import { resolvePrincipal, type Principal } from "./lib/auth";
import { D1Store, type Store } from "./store";
import { ThreadsClient } from "./threads/client";
import { mediaKey, putMedia, serveMedia } from "./services/media";
import {
  ackPolicy,
  rejectPolicy,
  HttpError,
  approvePost,
  editPost,
  ingestBatch,
  presentPost,
  publishNowPost,
  reopenPost,
  revokePost,
  upsertPolicy,
  type PostDeps,
} from "./services/posts";
import { publishDue, type PublisherDeps } from "./services/publisher";
import { buildInsightsSummary, syncBrandInsights, syncPostInsights, syncRecentInsights, type InsightsDeps } from "./services/insights";
import {
  cancelRadarDraftRequest,
  createRadarDraftRequest,
  fulfillRadarDraftRequest,
  listBrandRadarDraftRequests,
  listBrandRadarRuns,
  recordRadarRun,
} from "./services/radar";
import { configureBrandWebAnalytics, getBrandWebAnalytics, pullBrandWebAnalytics, pushWebAnalyticsSnapshot } from "./services/web-analytics";
import { buildAuthorizeUrl, completeOAuth, refreshTokens, tokenDecryptor } from "./services/accounts";

const MAX_JSON_BYTES = 1024 * 1024;

const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" },
  });

function log(level: "info" | "warn" | "error", msg: string, fields: Record<string, unknown> = {}) {
  console[level](JSON.stringify({ level, msg, ...fields }));
}

async function readJson(req: Request): Promise<unknown> {
  const len = Number(req.headers.get("content-length") ?? "0");
  if (len > MAX_JSON_BYTES) throw new HttpError(413, "BODY_TOO_LARGE", "JSON body too large");
  const text = await req.text();
  if (text.length > MAX_JSON_BYTES) throw new HttpError(413, "BODY_TOO_LARGE", "JSON body too large");
  try {
    return JSON.parse(text);
  } catch {
    throw new HttpError(400, "BAD_JSON", "body must be valid JSON");
  }
}

function threadsClient(env: Env): ThreadsClient {
  return new ThreadsClient({
    graphBase: env.THREADS_GRAPH_BASE,
    oauthBase: env.THREADS_OAUTH_BASE,
    appId: env.THREADS_APP_ID,
    appSecret: env.THREADS_APP_SECRET,
  });
}

/** One publisher configuration for both the cron and the human "publish now" path. */
function publisherDeps(env: Env, store: Store): PublisherDeps {
  return {
    store,
    threads: threadsClient(env),
    decryptToken: tokenDecryptor(env.TOKEN_ENC_KEY),
    mediaUrl: (m) => `${env.PUBLIC_BASE_URL}/media/${m.sha256}.${m.ext}`,
    now: () => new Date(),
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
  };
}

function insightsDeps(env: Env, store: Store): InsightsDeps {
  return {
    store,
    threads: threadsClient(env),
    decryptToken: tokenDecryptor(env.TOKEN_ENC_KEY),
    now: () => new Date(),
  };
}

function postDeps(env: Env, store: Store): PostDeps {
  return {
    store,
    now: () => new Date(),
    mediaExists: async (m) => (await env.MEDIA.head(mediaKey(m))) !== null,
  };
}

function range(url: URL): { from: string; to: string } {
  const now = Date.now();
  const from = url.searchParams.get("from") ?? new Date(now - 24 * 3600_000).toISOString();
  const to = url.searchParams.get("to") ?? new Date(now + 14 * 24 * 3600_000).toISOString();
  if (Number.isNaN(Date.parse(from)) || Number.isNaN(Date.parse(to))) throw new HttpError(400, "BAD_RANGE", "from/to must be ISO-8601");
  return { from: new Date(from).toISOString(), to: new Date(to).toISOString() };
}

function daysParam(url: URL): number {
  const raw = url.searchParams.get("days");
  if (!raw) return 30;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 1 || n > 90) throw new HttpError(400, "BAD_DAYS", "days must be between 1 and 90");
  return Math.round(n);
}

function uiContentType(pathname: string): string | null {
  if (pathname.endsWith(".js") || pathname.endsWith(".mjs")) return "text/javascript; charset=utf-8";
  if (pathname.endsWith(".css")) return "text/css; charset=utf-8";
  if (pathname.endsWith(".svg")) return "image/svg+xml";
  if (pathname.endsWith(".png")) return "image/png";
  if (pathname.endsWith(".json")) return "application/json; charset=utf-8";
  if (pathname.endsWith(".html") || pathname.endsWith("/")) return "text/html; charset=utf-8";
  return null;
}

function withUiHeaders(res: Response, pathname: string, connectSrc: string, cache: string): Response {
  const out = new Response(res.body, res);
  const inferred = uiContentType(pathname);
  if (res.ok && inferred) {
    out.headers.set("content-type", inferred);
  }
  out.headers.set("cache-control", cache);
  out.headers.set("x-frame-options", "DENY");
  out.headers.set("referrer-policy", "no-referrer");
  out.headers.set("x-content-type-options", "nosniff");
  out.headers.set(
    "content-security-policy",
    `default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; connect-src ${connectSrc}; frame-ancestors 'none'; base-uri 'none'`,
  );
  return out;
}

function requireBrand(url: URL): string {
  const b = url.searchParams.get("brand");
  if (!b) throw new HttpError(400, "BRAND_REQUIRED", "?brand= is required");
  return b;
}

async function route(req: Request, env: Env, url: URL): Promise<Response> {
  const { pathname } = url;
  const method = req.method;
  const isRead = method === "GET" || method === "HEAD";

  if (pathname === "/healthz") return json({ ok: true });
  if (isRead && pathname.startsWith("/media/")) {
    return serveMedia(env.MEDIA, pathname.slice("/media/".length), method === "HEAD");
  }

  if (isRead && (pathname === "/" || pathname === "/app")) return Response.redirect(new URL("/app/", url).toString(), 302);
  if (isRead && pathname === "/demo") return Response.redirect(new URL("/demo/", url).toString(), 302);
  if (isRead && pathname.startsWith("/demo/")) {
    // Public, data-free demo: the bundle runs DemoApi in the browser; it never calls /api/*.
    return withUiHeaders(await env.ASSETS.fetch(req), pathname, "'none'", "public, max-age=300");
  }
  if (isRead && pathname.startsWith("/app/")) {
    const viewer = await resolvePrincipal(req, env);
    if (viewer?.kind !== "human") return new Response("Forbidden: approver sign-in required.\n", { status: 403 });
    return withUiHeaders(await env.ASSETS.fetch(req), pathname, "'self'", "no-store");
  }

  const zone = pathname.startsWith("/api/agent/") ? "agent" : pathname.startsWith("/api/human/") || pathname.startsWith("/oauth/") ? "human" : null;
  if (!zone) return json({ error: "NOT_FOUND" }, 404);

  const principal = await resolvePrincipal(req, env);
  if (!principal) throw new HttpError(401, "UNAUTHENTICATED", "missing or invalid credentials");
  if (principal.kind !== zone) throw new HttpError(403, "WRONG_ZONE", `${principal.kind} principal cannot use ${zone} routes`);

  const store = new D1Store(env.DB);
  const deps = postDeps(env, store);
  const postId = /^\/api\/(?:agent|human)\/posts\/([\w-]+)(?:\/(approve|revoke|reopen|audit|publish-now|insights\/refresh))?$/.exec(pathname);

  // ---------- Maker (agent) ----------
  if (zone === "agent") {
    if (method === "PUT" && pathname === "/api/agent/brands") return json(await upsertPolicy(deps, principal, await readJson(req)));
    if (method === "PUT" && pathname === "/api/agent/media") {
      return json(await putMedia(env.MEDIA, new Uint8Array(await req.arrayBuffer())), 201);
    }
    if (method === "POST" && pathname === "/api/agent/batches") {
      const { policy, results } = await ingestBatch(deps, principal, await readJson(req));
      return json({ policy, results, review_url: `${env.PUBLIC_BASE_URL}/app/` }, 201);
    }
    if (method === "GET" && pathname === "/api/agent/posts") {
      const { from, to } = range(url);
      return json((await store.listPosts(requireBrand(url), from, to)).map(presentPost));
    }
    if (method === "GET" && pathname === "/api/agent/insights") {
      return json(await buildInsightsSummary(store, requireBrand(url), daysParam(url), new Date()));
    }
    if (method === "POST" && pathname === "/api/agent/insights/sync") {
      const r = await syncBrandInsights(insightsDeps(env, store), requireBrand(url), {
        days: daysParam(url),
        limit: 30,
        minAgeMs: 15 * 60_000,
      });
      log("info", "insights_agent_sync", { brand_id: requireBrand(url), synced: r.synced, native_synced: r.native_synced, skipped: r.skipped, failed: r.failed });
      return json(r);
    }
    if (method === "POST" && pathname === "/api/agent/radar/runs") {
      return json(await recordRadarRun(store, principal, await readJson(req), new Date()), 201);
    }
    if (method === "GET" && pathname === "/api/agent/radar") {
      const lim = Number(url.searchParams.get("limit") ?? "10");
      return json(await listBrandRadarRuns(store, requireBrand(url), Number.isFinite(lim) ? lim : 10));
    }
    if (method === "GET" && pathname === "/api/agent/radar/requests") {
      const lim = Number(url.searchParams.get("limit") ?? "30");
      const status = url.searchParams.get("status");
      return json(await listBrandRadarDraftRequests(store, requireBrand(url), status, Number.isFinite(lim) ? lim : 30));
    }
    const agentRadarFulfill = /^\/api\/agent\/radar\/requests\/([\w-]+)\/fulfill$/.exec(pathname);
    if (agentRadarFulfill && method === "POST") {
      return json(await fulfillRadarDraftRequest(store, principal, agentRadarFulfill[1] as string, await readJson(req), new Date()));
    }
    if (method === "POST" && pathname === "/api/agent/analytics/web") {
      return json(await pushWebAnalyticsSnapshot(store, principal, await readJson(req), new Date()), 201);
    }
    if (method === "GET" && pathname === "/api/agent/analytics/web") {
      return json(await getBrandWebAnalytics(store, requireBrand(url), daysParam(url)));
    }
    if (postId && !postId[2]) {
      if (method === "GET") {
        const p = await store.getPost(postId[1] as string);
        return p ? json(presentPost(p)) : json({ error: "POST_NOT_FOUND" }, 404);
      }
      if (method === "PATCH") return json(presentPost(await editPost(deps, principal, postId[1] as string, await readJson(req))));
    }
    return json({ error: "NOT_FOUND" }, 404);
  }

  // ---------- Checker (human) ----------
  const human = principal as Extract<Principal, { kind: "human" }>;
  if (method === "GET" && pathname === "/api/human/me") return json({ email: human.email });
  if (method === "GET" && pathname === "/api/human/brands/list") return json(await store.listBrands());
  if (method === "PUT" && pathname === "/api/human/media") {
    return json(await putMedia(env.MEDIA, new Uint8Array(await req.arrayBuffer())), 201);
  }
  if (method === "GET" && pathname === "/api/human/brands") {
    const b = await store.getBrand(requireBrand(url));
    if (!b) return json({ error: "BRAND_NOT_FOUND" }, 404);
    return json({
      id: b.id,
      display_name: b.display_name,
      timezone: b.timezone,
      policy: JSON.parse(b.policy_json),
      policy_sha256: b.policy_sha256,
      policy_acked: b.policy_acked_at !== null,
      policy_acked_by: b.policy_acked_by,
      policy_acked_at: b.policy_acked_at,
      pending_policy: b.pending_policy_json ? JSON.parse(b.pending_policy_json) : null,
      pending_policy_sha256: b.pending_policy_sha256,
      pending_since: b.pending_since,
      threads_username: b.threads_username,
      connected: Boolean(b.token_ciphertext),
      token_expires_at: b.token_expires_at,
      web_analytics_url: b.web_analytics_url ?? null,
      web_analytics_has_token: Boolean(b.web_analytics_token_ciphertext),
    });
  }
  const policyAction = /^\/api\/human\/brands\/([\w-]+)\/policy\/(ack|reject)$/.exec(pathname);
  if (policyAction && method === "POST") {
    const fn = policyAction[2] === "ack" ? ackPolicy : rejectPolicy;
    return json(await fn(deps, human, policyAction[1] as string, await readJson(req)));
  }
  const brandInsightsRefresh = /^\/api\/human\/brands\/([\w-]+)\/insights\/refresh$/.exec(pathname);
  if (brandInsightsRefresh && method === "POST") {
    const r = await syncBrandInsights(insightsDeps(env, store), brandInsightsRefresh[1] as string, {
      days: daysParam(url),
      limit: 30,
      actor: human.email,
    });
    log("info", "insights_brand_sync", { brand_id: brandInsightsRefresh[1], actor: human.email, synced: r.synced, native_synced: r.native_synced, failed: r.failed });
    return json(r);
  }
  const brandWebAnalyticsCfg = /^\/api\/human\/brands\/([\w-]+)\/web-analytics$/.exec(pathname);
  if (brandWebAnalyticsCfg && method === "PUT") {
    return json(await configureBrandWebAnalytics(store, human, brandWebAnalyticsCfg[1] as string, env.TOKEN_ENC_KEY, await readJson(req), new Date()));
  }
  const brandWebAnalyticsRefresh = /^\/api\/human\/brands\/([\w-]+)\/web-analytics\/refresh$/.exec(pathname);
  if (brandWebAnalyticsRefresh && method === "POST") {
    const b = await store.getBrand(brandWebAnalyticsRefresh[1] as string);
    if (!b) return json({ error: "BRAND_NOT_FOUND" }, 404);
    const view = await pullBrandWebAnalytics(store, b, env.TOKEN_ENC_KEY, { days: daysParam(url), actor: human.email });
    log("info", "web_analytics_pull", { brand_id: b.id, actor: human.email, ok: !view.error, visits: view.data?.totals.visits ?? 0 });
    return json(view);
  }
  if (method === "GET" && pathname === "/api/human/insights") {
    return json(await buildInsightsSummary(store, requireBrand(url), daysParam(url), new Date()));
  }
  if (method === "GET" && pathname === "/api/human/radar") {
    const lim = Number(url.searchParams.get("limit") ?? "15");
    return json(await listBrandRadarRuns(store, requireBrand(url), Number.isFinite(lim) ? lim : 15));
  }
  if (method === "GET" && pathname === "/api/human/radar/requests") {
    const lim = Number(url.searchParams.get("limit") ?? "30");
    const status = url.searchParams.get("status");
    return json(await listBrandRadarDraftRequests(store, requireBrand(url), status, Number.isFinite(lim) ? lim : 30));
  }
  if (method === "POST" && pathname === "/api/human/radar/requests") {
    const res = await createRadarDraftRequest(store, human, await readJson(req), new Date());
    return json(res.request, res.created ? 201 : 200);
  }
  const humanRadarCancel = /^\/api\/human\/radar\/requests\/([\w-]+)\/cancel$/.exec(pathname);
  if (humanRadarCancel && method === "POST") {
    return json(await cancelRadarDraftRequest(store, human, humanRadarCancel[1] as string, new Date()));
  }
  if (method === "GET" && pathname === "/api/human/web-analytics") {
    return json(await getBrandWebAnalytics(store, requireBrand(url), daysParam(url)));
  }
  if (method === "GET" && pathname === "/api/human/posts") {
    const { from, to } = range(url);
    return json((await store.listPosts(requireBrand(url), from, to)).map(presentPost));
  }
  if (postId) {
    const id = postId[1] as string;
    const action = postId[2];
    if (!action && method === "GET") {
      const p = await store.getPost(id);
      return p ? json(presentPost(p)) : json({ error: "POST_NOT_FOUND" }, 404);
    }
    if (!action && method === "PATCH") return json(presentPost(await editPost(deps, human, id, await readJson(req))));
    if (action === "approve" && method === "POST") return json(presentPost(await approvePost(deps, human, id, await readJson(req))));
    if (action === "revoke" && method === "POST") return json(presentPost(await revokePost(deps, human, id)));
    if (action === "reopen" && method === "POST") return json(presentPost(await reopenPost(deps, human, id)));
    if (action === "publish-now" && method === "POST") {
      const r = await publishNowPost(deps, publisherDeps(env, store), human, id, await readJson(req));
      log("info", "publish_now", { post_id: id, actor: human.email, outcome: r.outcome });
      return json({ outcome: r.outcome, post: presentPost(r.post) });
    }
    if (action === "insights/refresh" && method === "POST") {
      const updated = await syncPostInsights(insightsDeps(env, store), id, human.email);
      log("info", "insights_post_sync", { post_id: id, actor: human.email });
      return json(presentPost(updated));
    }
    if (action === "audit" && method === "GET") return json(await store.listAudit(id));
  }

  if (method === "GET" && pathname === "/oauth/start") {
    const brandId = requireBrand(url);
    if (!(await store.getBrand(brandId))) throw new HttpError(404, "BRAND_NOT_FOUND", `brand ${brandId} not registered`);
    const location = await buildAuthorizeUrl({
      authorizeUrl: env.THREADS_AUTHORIZE_URL,
      appId: env.THREADS_APP_ID,
      redirectUri: `${env.PUBLIC_BASE_URL}/oauth/callback`,
      brandId,
      approverEmail: human.email,
      stateKey: env.STATE_HMAC_KEY,
      nowSec: Math.floor(Date.now() / 1000),
    });
    return Response.redirect(location, 302);
  }
  if (method === "GET" && pathname === "/oauth/callback") {
    const code = url.searchParams.get("code");
    const state = url.searchParams.get("state");
    if (!code || !state) throw new HttpError(400, "OAUTH_DENIED", url.searchParams.get("error_description") ?? "authorization was not granted");
    const r = await completeOAuth({
      store,
      threads: threadsClient(env),
      code,
      state,
      redirectUri: `${env.PUBLIC_BASE_URL}/oauth/callback`,
      stateKey: env.STATE_HMAC_KEY,
      encKey: env.TOKEN_ENC_KEY,
      approverEmail: human.email,
      now: new Date(),
    }).catch((e: unknown) => {
      throw new HttpError(400, "OAUTH_FAILED", e instanceof Error ? e.message : "OAuth failed");
    });
    return new Response(`threadsgate: brand "${r.brand_id}" is now connected to @${r.username ?? "unknown"}. You can close this tab.\n`, {
      headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" },
    });
  }

  return json({ error: "NOT_FOUND" }, 404);
}

async function syncConfiguredWebAnalytics(store: D1Store, env: Env, now: Date): Promise<{ checked: number; ok: number; failed: number }> {
  const brands = await store.listConnectedBrands();
  let checked = 0;
  let ok = 0;
  let failed = 0;
  for (const b of brands) {
    if (!b.web_analytics_url) continue;
    checked++;
    try {
      const r = await pullBrandWebAnalytics(store, b, env.TOKEN_ENC_KEY, { days: 30, now });
      if (!r.error) ok++;
      else failed++;
    } catch {
      failed++;
    }
  }
  return { checked, ok, failed };
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    try {
      return await route(req, env, url);
    } catch (err) {
      if (err instanceof HttpError) {
        if (err.status >= 500) log("error", err.message, { code: err.code, path: url.pathname });
        return json({ error: err.code, message: err.message, detail: err.detail }, err.status);
      }
      log("error", "unhandled", { path: url.pathname, message: err instanceof Error ? err.message : String(err) });
      return json({ error: "INTERNAL" }, 500);
    }
  },

  async scheduled(controller: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    const store = new D1Store(env.DB);
    const threads = threadsClient(env);
    const now = new Date();
    if (controller.cron === "17 3 * * *") {
      ctx.waitUntil(
        Promise.all([
          refreshTokens({ store, threads, encKey: env.TOKEN_ENC_KEY, now }).then((r) => log("info", "token_refresh", r)),
          syncRecentInsights(insightsDeps(env, store), { days: 30, limit: 25 }).then((r) => log("info", "insights_daily_sync", r)),
          syncConfiguredWebAnalytics(store, env, now).then((r) => log("info", "web_analytics_daily_sync", r)),
        ]),
      );
      return;
    }
    const outcomes = await publishDue(publisherDeps(env, store));
    if (outcomes.length > 0) log("info", "publish_run", { outcomes });
    if (now.getUTCMinutes() === 0 && now.getUTCHours() % 6 === 0) {
      ctx.waitUntil(
        Promise.all([
          syncRecentInsights(insightsDeps(env, store), { days: 30, limit: 20 }).then((r) => log("info", "insights_periodic_sync", r)),
          syncConfiguredWebAnalytics(store, env, now).then((r) => log("info", "web_analytics_periodic_sync", r)),
        ]),
      );
    }
  },
} satisfies ExportedHandler<Env>;
