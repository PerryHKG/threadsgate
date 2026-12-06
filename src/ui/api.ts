/**
 * Simulator data access. `HttpApi` talks to the Worker's /api/human/* routes.
 * `DemoApi` runs entirely in the browser using the SAME core lint/hash modules
 * as the server, so the demo behaves like production (stale-hash refusals included).
 */
import { canonicalPostHash, type MediaRef, type Segment } from "../core/hash";
import { hasBlocking, lintSegments, type LintFinding } from "../core/lint";
import type { BrandPolicy } from "../core/policy";
import { STREETCOMP_DEMO_POLICY, demoPosts } from "./demo-data";

export type Status = "DRAFT" | "APPROVED" | "PUBLISHING" | "PUBLISHED" | "FAILED" | "RECONCILE_MISMATCH" | "REVOKED";

export interface Post {
  id: string;
  brand_id: string;
  batch_id: string | null;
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
  updated_at: string;
}

export interface Brand {
  id: string;
  display_name: string;
  timezone: string;
  policy: BrandPolicy;
  policy_sha256: string;
  threads_username: string | null;
  connected: boolean;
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
  brand(id: string): Promise<Brand>;
  posts(brandId: string, from: string, to: string): Promise<Post[]>;
  patch(id: string, p: Patch): Promise<Post>;
  approve(id: string, sha: string): Promise<Post>;
  revoke(id: string): Promise<Post>;
  reopen(id: string): Promise<Post>;
  audit(id: string): Promise<AuditItem[]>;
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
  brand(id: string) {
    return this.call<Brand>(`/api/human/brands?brand=${encodeURIComponent(id)}`);
  }
  posts(brandId: string, from: string, to: string) {
    const q = new URLSearchParams({ brand: brandId, from, to });
    return this.call<Post[]>(`/api/human/posts?${q}`);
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
  audit(id: string) {
    return this.call<AuditItem[]>(`/api/human/posts/${encodeURIComponent(id)}/audit`);
  }
  mediaUrl(m: MediaRef) {
    return `/media/${m.sha256}.${m.ext}`;
  }
}

export class DemoApi implements Api {
  readonly demo = true;
  private store = new Map<string, Post>();
  private log = new Map<string, AuditItem[]>();
  private ready: Promise<void>;
  private readonly email = "you@example.com";

  constructor() {
    this.ready = (async () => {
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
  private audit_(p: Post, action: string, detail?: Record<string, unknown>) {
    this.log.get(p.id)?.push({ actor: this.email, action, content_sha256: p.content_sha256, at: new Date().toISOString(), detail });
  }
  private clone(p: Post): Post {
    return JSON.parse(JSON.stringify(p)) as Post;
  }
  async me() {
    return { email: this.email };
  }
  async brand(): Promise<Brand> {
    return {
      id: "streetcomp",
      display_name: "Streetcomp",
      timezone: STREETCOMP_DEMO_POLICY.timezone,
      policy: STREETCOMP_DEMO_POLICY,
      policy_sha256: "demo",
      threads_username: "streetcomp",
      connected: false,
    };
  }
  async posts(_b: string, from: string, to: string) {
    await this.ready;
    return [...this.store.values()]
      .filter((p) => p.scheduled_at >= from && p.scheduled_at < to)
      .sort((a, b) => a.scheduled_at.localeCompare(b.scheduled_at))
      .map((p) => this.clone(p));
  }
  async patch(id: string, patch: Patch) {
    const p = await this.get(id);
    if (!["DRAFT", "APPROVED", "REVOKED", "FAILED"].includes(p.status)) throw new ApiError(409, "NOT_EDITABLE", `post is ${p.status}`);
    const wasApproved = p.status === "APPROVED";
    if (patch.segments) p.segments = patch.segments;
    if (patch.is_made_with_ai !== undefined) p.is_made_with_ai = patch.is_made_with_ai;
    if (patch.topic_tag !== undefined) p.topic_tag = patch.topic_tag;
    const from = p.content_sha256;
    p.content_sha256 = await canonicalPostHash({ brand_id: p.brand_id, segments: p.segments, is_made_with_ai: p.is_made_with_ai, topic_tag: p.topic_tag });
    p.lint = lintSegments(p.segments, STREETCOMP_DEMO_POLICY, { isMadeWithAi: p.is_made_with_ai });
    p.status = "DRAFT";
    p.approved_sha256 = p.approved_by = p.approved_at = null;
    p.updated_at = new Date().toISOString();
    this.audit_(p, wasApproved ? "post.edited_approval_voided" : "post.edited", { from, to: p.content_sha256 });
    return this.clone(p);
  }
  async approve(id: string, sha: string) {
    const p = await this.get(id);
    if (p.status !== "DRAFT") throw new ApiError(409, "NOT_DRAFT", `post is ${p.status}`);
    if (p.content_sha256 !== sha) throw new ApiError(409, "STALE_VIEW", "content changed since you loaded it");
    if (hasBlocking(p.lint)) throw new ApiError(422, "LINT_BLOCKING", "P0 lint findings must be fixed first");
    p.status = "APPROVED";
    p.approved_sha256 = sha;
    p.approved_by = this.email;
    p.approved_at = p.updated_at = new Date().toISOString();
    this.audit_(p, "post.approved");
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
  async audit(id: string) {
    await this.ready;
    return [...(this.log.get(id) ?? [])];
  }
  mediaUrl(m: MediaRef) {
    // Demo placeholder image (inline SVG data URL), labelled with the alt text.
    const label = (m.alt_text ?? m.sha256.slice(0, 8)).replace(/[<>&"']/g, "");
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="600" height="750"><rect width="100%" height="100%" fill="#e9e5dc"/><text x="50%" y="50%" font-family="system-ui" font-size="36" text-anchor="middle" fill="#6b6457">${label}</text></svg>`;
    return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  }
}
