/** In-memory Store with the same conditional-update semantics as D1Store. */
import type { AuditEntry, BrandRow, ContentUpdate, PostRow, PostStatus, Store } from "../src/store";

export class MemoryStore implements Store {
  brands = new Map<string, BrandRow>();
  posts = new Map<string, PostRow>();
  auditLog: AuditEntry[] = [];

  async getBrand(id: string) {
    const b = this.brands.get(id);
    return b ? { ...b } : null;
  }
  async upsertBrandPolicy(b: Pick<BrandRow, "id" | "display_name" | "timezone" | "policy_json" | "policy_sha256">, now: string) {
    const prev = this.brands.get(b.id);
    this.brands.set(b.id, {
      threads_user_id: null,
      threads_username: null,
      token_ciphertext: null,
      token_iv: null,
      token_expires_at: null,
      token_refreshed_at: null,
      created_at: now,
      ...prev,
      ...b,
      updated_at: now,
    });
  }
  async setBrandToken(id: string, t: Parameters<Store["setBrandToken"]>[1], now: string) {
    const b = this.brands.get(id);
    if (!b) return;
    Object.assign(b, {
      token_ciphertext: t.token_ciphertext,
      token_iv: t.token_iv,
      token_expires_at: t.token_expires_at,
      token_refreshed_at: t.token_refreshed_at,
      threads_user_id: t.threads_user_id ?? b.threads_user_id,
      threads_username: t.threads_username ?? b.threads_username,
      updated_at: now,
    });
  }
  async listBrandsNeedingRefresh(before: string) {
    return [...this.brands.values()].filter((b) => b.token_ciphertext && (b.token_refreshed_at ?? "") < before).map((b) => ({ ...b }));
  }
  async insertPost(p: PostRow) {
    if (this.posts.has(p.id)) throw new Error("UNIQUE constraint failed");
    this.posts.set(p.id, { ...p });
  }
  async getPost(id: string) {
    const p = this.posts.get(id);
    return p ? { ...p } : null;
  }
  async listPosts(brandId: string, from: string, to: string) {
    return [...this.posts.values()]
      .filter((p) => p.brand_id === brandId && p.scheduled_at >= from && p.scheduled_at < to)
      .sort((a, b) => a.scheduled_at.localeCompare(b.scheduled_at))
      .map((p) => ({ ...p }));
  }
  async updateContent(id: string, u: ContentUpdate) {
    const p = this.posts.get(id);
    if (!p || !["DRAFT", "APPROVED", "REVOKED", "FAILED"].includes(p.status)) return false;
    Object.assign(p, u, { status: "DRAFT", approved_sha256: null, approved_by: null, approved_at: null });
    return true;
  }
  async approve(id: string, sha: string, by: string, at: string) {
    const p = this.posts.get(id);
    if (!p || p.status !== "DRAFT" || p.content_sha256 !== sha) return false;
    Object.assign(p, { status: "APPROVED", approved_sha256: p.content_sha256, approved_by: by, approved_at: at, updated_at: at });
    return true;
  }
  async revoke(id: string, at: string) {
    const p = this.posts.get(id);
    if (!p || !["DRAFT", "APPROVED", "FAILED"].includes(p.status)) return false;
    Object.assign(p, { status: "REVOKED", approved_sha256: null, approved_by: null, approved_at: null, updated_at: at });
    return true;
  }
  async reopen(id: string, at: string) {
    const p = this.posts.get(id);
    if (!p || !["FAILED", "REVOKED"].includes(p.status)) return false;
    Object.assign(p, { status: "DRAFT", approved_sha256: null, approved_by: null, approved_at: null, updated_at: at });
    return true;
  }
  async listDue(now: string, limit: number) {
    return [...this.posts.values()]
      .filter((p) => p.status === "APPROVED" && p.scheduled_at <= now)
      .sort((a, b) => a.scheduled_at.localeCompare(b.scheduled_at))
      .slice(0, limit)
      .map((p) => ({ ...p }));
  }
  async listStuckPublishing(before: string) {
    return [...this.posts.values()].filter((p) => p.status === "PUBLISHING" && p.updated_at < before).map((p) => ({ ...p }));
  }
  async claim(id: string, at: string) {
    const p = this.posts.get(id);
    if (!p || p.status !== "APPROVED") return false;
    Object.assign(p, { status: "PUBLISHING", attempt_count: p.attempt_count + 1, updated_at: at });
    return true;
  }
  async saveProgress(id: string, publishedJson: string, at: string) {
    const p = this.posts.get(id);
    if (p) Object.assign(p, { published_json: publishedJson, updated_at: at });
  }
  async finish(id: string, status: PostStatus, lastError: string | null, at: string) {
    const p = this.posts.get(id);
    if (p) Object.assign(p, { status, last_error: lastError, updated_at: at });
  }
  async releaseForRetry(id: string, lastError: string, at: string) {
    const p = this.posts.get(id);
    if (p && p.status === "PUBLISHING") Object.assign(p, { status: "APPROVED", last_error: lastError, updated_at: at });
  }
  async countPublishedSince(brandId: string, since: string) {
    return [...this.posts.values()].filter(
      (p) => p.brand_id === brandId && (p.status === "PUBLISHED" || p.status === "RECONCILE_MISMATCH") && p.updated_at >= since,
    ).length;
  }
  async audit(e: AuditEntry) {
    this.auditLog.push({ ...e });
  }
  async listAudit(postId: string) {
    return this.auditLog.filter((e) => e.post_id === postId);
  }
}
