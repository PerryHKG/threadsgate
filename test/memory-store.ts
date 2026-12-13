/** In-memory Store with the same conditional-update semantics as D1Store. */
import type {
  AccountPostRow,
  AccountProfileRow,
  AuditEntry,
  BrandRow,
  BrandSummary,
  ContentUpdate,
  PostRow,
  PostStatus,
  RadarDraftRequestRow,
  RadarDraftRequestStatus,
  RadarRunRow,
  Store,
  WebAnalyticsSnapshotRow,
} from "../src/store";

export class MemoryStore implements Store {
  brands = new Map<string, BrandRow>();
  posts = new Map<string, PostRow>();
  auditLog: AuditEntry[] = [];

  async getBrand(id: string) {
    const b = this.brands.get(id);
    return b ? { ...b } : null;
  }
  async listBrands(): Promise<BrandSummary[]> {
    return [...this.brands.values()]
      .sort((a, b) => a.display_name.localeCompare(b.display_name) || a.id.localeCompare(b.id))
      .map((b) => {
        const bPosts = [...this.posts.values()].filter((p) => p.brand_id === b.id);
        return {
          id: b.id,
          display_name: b.display_name,
          timezone: b.timezone,
          threads_username: b.threads_username,
          connected: Boolean(b.token_ciphertext),
          policy_acked: b.policy_acked_at !== null,
          has_pending_policy: b.pending_policy_sha256 !== null,
          draft_count: bPosts.filter((p) => p.status === "DRAFT").length,
          approved_count: bPosts.filter((p) => p.status === "APPROVED").length,
        };
      });
  }
  async createBrand(b: Pick<BrandRow, "id" | "display_name" | "timezone" | "policy_json" | "policy_sha256">, now: string) {
    if (this.brands.has(b.id)) return false;
    this.brands.set(b.id, {
      threads_user_id: null,
      threads_username: null,
      token_ciphertext: null,
      token_iv: null,
      token_expires_at: null,
      token_refreshed_at: null,
      pending_policy_json: null,
      pending_policy_sha256: null,
      pending_since: null,
      policy_acked_by: null,
      policy_acked_at: null,
      created_at: now,
      ...b,
      updated_at: now,
    });
    return true;
  }
  async proposePolicy(id: string, json: string, sha: string, now: string) {
    const b = this.brands.get(id);
    if (b) Object.assign(b, { pending_policy_json: json, pending_policy_sha256: sha, pending_since: now, updated_at: now });
  }
  async ackPolicy(id: string, sha: string, promoted: { display_name: string; timezone: string } | null, by: string, at: string) {
    const b = this.brands.get(id);
    if (!b) return false;
    if (promoted) {
      if (b.pending_policy_sha256 !== sha) return false;
      Object.assign(b, {
        policy_json: b.pending_policy_json,
        policy_sha256: b.pending_policy_sha256,
        ...promoted,
        pending_policy_json: null,
        pending_policy_sha256: null,
        pending_since: null,
        policy_acked_by: by,
        policy_acked_at: at,
        updated_at: at,
      });
      return true;
    }
    if (b.pending_policy_sha256 !== null || b.policy_acked_at !== null || b.policy_sha256 !== sha) return false;
    Object.assign(b, { policy_acked_by: by, policy_acked_at: at, updated_at: at });
    return true;
  }
  async rejectPendingPolicy(id: string, sha: string, at: string) {
    const b = this.brands.get(id);
    if (!b || b.pending_policy_sha256 !== sha) return false;
    Object.assign(b, { pending_policy_json: null, pending_policy_sha256: null, pending_since: null, updated_at: at });
    return true;
  }
  async updateLint(postId: string, lintJson: string, policySha: string) {
    const p = this.posts.get(postId);
    if (p) Object.assign(p, { lint_json: lintJson, policy_sha256: policySha });
  }
  /** Test helper: install an active, acknowledged policy directly. */
  forcePolicy(b: Pick<BrandRow, "id" | "display_name" | "timezone" | "policy_json" | "policy_sha256">, now: string) {
    const prev = this.brands.get(b.id);
    if (!prev) {
      void this.createBrand(b, now);
    }
    Object.assign(this.brands.get(b.id)!, b, { policy_acked_by: "test", policy_acked_at: now, updated_at: now });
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
      .sort((a, b) => a.scheduled_at.localeCompare(b.scheduled_at) || a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id))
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
  async revokeCandidateSiblings(brandId: string, candidateGroup: string, chosenId: string, at: string) {
    const revoked: PostRow[] = [];
    for (const p of [...this.posts.values()].sort((a, b) => a.id.localeCompare(b.id))) {
      if (p.brand_id === brandId && p.candidate_group === candidateGroup && p.id !== chosenId && p.status === "DRAFT") {
        Object.assign(p, { status: "REVOKED", approved_sha256: null, approved_by: null, approved_at: null, updated_at: at });
        revoked.push({ ...p });
      }
    }
    return revoked;
  }
  async reopen(id: string, at: string) {
    const p = this.posts.get(id);
    if (!p || !["FAILED", "REVOKED"].includes(p.status)) return false;
    Object.assign(p, { status: "DRAFT", approved_sha256: null, approved_by: null, approved_at: null, updated_at: at });
    return true;
  }
  async expedite(id: string, sha: string, approver: string | null, at: string) {
    const p = this.posts.get(id);
    if (!p) return false;
    if (approver) {
      if (p.status !== "DRAFT" || p.content_sha256 !== sha) return false;
      Object.assign(p, { status: "APPROVED", approved_sha256: p.content_sha256, approved_by: approver, approved_at: at, scheduled_at: at, updated_at: at });
      return true;
    }
    if (p.status !== "APPROVED" || p.approved_sha256 !== sha || p.content_sha256 !== sha) return false;
    Object.assign(p, { scheduled_at: at, updated_at: at });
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
  async updateInsights(postId: string, insightsJson: string, at: string) {
    const p = this.posts.get(postId);
    if (p) Object.assign(p, { insights_json: insightsJson, insights_updated_at: at });
  }
  async listPublishedForInsights(brandId: string | null, since: string, limit: number) {
    const rows = [...this.posts.values()].filter(
      (p) =>
        (brandId === null || p.brand_id === brandId) &&
        (p.status === "PUBLISHED" || p.status === "RECONCILE_MISMATCH") &&
        p.scheduled_at >= since,
    );
    if (brandId !== null) {
      rows.sort((a, b) => b.scheduled_at.localeCompare(a.scheduled_at) || b.id.localeCompare(a.id));
    } else {
      rows.sort(
        (a, b) =>
          (a.insights_updated_at ?? "").localeCompare(b.insights_updated_at ?? "") ||
          b.scheduled_at.localeCompare(a.scheduled_at) ||
          b.id.localeCompare(a.id),
      );
    }
    return rows.slice(0, limit).map((p) => ({ ...p }));
  }
  async audit(e: AuditEntry) {
    this.auditLog.push({ ...e });
  }
  async listAudit(postId: string) {
    return this.auditLog.filter((e) => e.post_id === postId);
  }

  accountPosts = new Map<string, AccountPostRow>();
  accountProfiles = new Map<string, AccountProfileRow>();
  radarRuns: RadarRunRow[] = [];
  webSnapshots = new Map<string, WebAnalyticsSnapshotRow>();

  async listConnectedBrands() {
    return [...this.brands.values()]
      .filter((b) => Boolean(b.token_ciphertext) || Boolean(b.web_analytics_url))
      .map((b) => ({ ...b }));
  }

  async setBrandWebAnalytics(
    id: string,
    cfg: { web_analytics_url: string | null; web_analytics_token_ciphertext: string | null; web_analytics_token_iv: string | null },
    now: string,
  ) {
    const b = this.brands.get(id);
    if (!b) return;
    Object.assign(b, cfg, { updated_at: now });
  }

  async upsertAccountPost(row: AccountPostRow) {
    this.accountPosts.set(`${row.brand_id}:${row.media_id}`, { ...row });
  }

  async listAccountPosts(brandId: string, sinceIso: string, limit: number) {
    return [...this.accountPosts.values()]
      .filter((r) => r.brand_id === brandId && r.published_at >= sinceIso)
      .sort((a, b) => b.published_at.localeCompare(a.published_at) || b.media_id.localeCompare(a.media_id))
      .slice(0, limit)
      .map((r) => ({ ...r }));
  }

  async upsertAccountProfile(row: AccountProfileRow) {
    this.accountProfiles.set(row.brand_id, { ...row });
  }

  async getAccountProfile(brandId: string) {
    const r = this.accountProfiles.get(brandId);
    return r ? { ...r } : null;
  }

  async insertRadarRun(row: RadarRunRow) {
    const idx = this.radarRuns.findIndex((r) => r.id === row.id);
    if (idx >= 0) this.radarRuns[idx] = { ...row };
    else this.radarRuns.push({ ...row });
  }

  async listRadarRuns(brandId: string, limit: number) {
    return this.radarRuns
      .filter((r) => r.brand_id === brandId)
      .sort((a, b) => b.run_at.localeCompare(a.run_at) || b.created_at.localeCompare(a.created_at))
      .slice(0, limit)
      .map((r) => ({ ...r }));
  }

  radarRequests = new Map<string, RadarDraftRequestRow>();

  async insertRadarDraftRequest(row: RadarDraftRequestRow) {
    this.radarRequests.set(row.id, { ...row });
  }

  async getRadarDraftRequest(id: string) {
    const r = this.radarRequests.get(id);
    return r ? { ...r } : null;
  }

  async listRadarDraftRequests(brandId: string, status: RadarDraftRequestStatus | null, limit: number) {
    return [...this.radarRequests.values()]
      .filter((r) => r.brand_id === brandId && (status === null || r.status === status))
      .sort((a, b) => b.requested_at.localeCompare(a.requested_at) || b.id.localeCompare(a.id))
      .slice(0, limit)
      .map((r) => ({ ...r }));
  }

  async updateRadarDraftRequestStatus(
    id: string,
    expectedStatus: RadarDraftRequestStatus,
    nextStatus: RadarDraftRequestStatus,
    fulfilledPostId: string | null,
    at: string,
  ) {
    const r = this.radarRequests.get(id);
    if (!r || r.status !== expectedStatus) return false;
    r.status = nextStatus;
    if (nextStatus === "FULFILLED") {
      r.fulfilled_post_id = fulfilledPostId;
      r.fulfilled_at = at;
    }
    return true;
  }

  async upsertWebAnalyticsSnapshot(row: WebAnalyticsSnapshotRow) {
    this.webSnapshots.set(`${row.brand_id}:${row.window_days}`, { ...row });
  }

  async getWebAnalyticsSnapshot(brandId: string, windowDays: number) {
    const exact = this.webSnapshots.get(`${brandId}:${windowDays}`);
    if (exact) return { ...exact };
    const fallback = [...this.webSnapshots.values()]
      .filter((r) => r.brand_id === brandId)
      .sort((a, b) => b.fetched_at.localeCompare(a.fetched_at))[0];
    return fallback ? { ...fallback } : null;
  }
}
