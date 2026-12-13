/**
 * Persistence boundary. `Store` is an interface so business logic (publisher,
 * approval) is testable with an in-memory implementation; `D1Store` is the
 * production implementation using only parameterized statements.
 */

export type PostStatus = "DRAFT" | "APPROVED" | "PUBLISHING" | "PUBLISHED" | "FAILED" | "RECONCILE_MISMATCH" | "REVOKED";

export interface BrandRow {
  id: string;
  display_name: string;
  timezone: string;
  policy_json: string;
  policy_sha256: string;
  threads_user_id: string | null;
  threads_username: string | null;
  token_ciphertext: string | null;
  token_iv: string | null;
  token_expires_at: string | null;
  token_refreshed_at: string | null;
  pending_policy_json: string | null;
  pending_policy_sha256: string | null;
  pending_since: string | null;
  policy_acked_by: string | null;
  policy_acked_at: string | null;
  web_analytics_url?: string | null;
  web_analytics_token_ciphertext?: string | null;
  web_analytics_token_iv?: string | null;
  created_at: string;
  updated_at: string;
}

export interface PublishedSegment {
  segment: number;
  media_id: string;
  permalink: string | null;
  readback_sha256: string;
  match: boolean;
}

export interface PostRow {
  id: string;
  brand_id: string;
  batch_id: string | null;
  candidate_group: string | null;
  reviewer_note: string | null;
  scheduled_at: string;
  status: PostStatus;
  segments_json: string;
  is_made_with_ai: number;
  topic_tag: string | null;
  content_sha256: string;
  approved_sha256: string | null;
  approved_by: string | null;
  approved_at: string | null;
  lint_json: string;
  policy_sha256: string;
  attempt_count: number;
  last_error: string | null;
  published_json: string;
  insights_json?: string | null;
  insights_updated_at?: string | null;
  created_by: string;
  created_at: string;
  updated_at: string;
}

export interface AuditEntry {
  brand_id: string | null;
  post_id: string | null;
  actor: string;
  action: string;
  content_sha256?: string | null;
  detail?: Record<string, unknown>;
  at: string;
}

export interface ContentUpdate {
  segments_json: string;
  content_sha256: string;
  lint_json: string;
  is_made_with_ai: number;
  topic_tag: string | null;
  reviewer_note: string | null;
  scheduled_at: string;
  policy_sha256: string;
  updated_at: string;
}

export interface BrandSummary {
  id: string;
  display_name: string;
  timezone: string;
  threads_username: string | null;
  connected: boolean;
  policy_acked: boolean;
  has_pending_policy: boolean;
  draft_count: number;
  approved_count: number;
}

export interface AccountPostRow {
  brand_id: string;
  media_id: string;
  managed_post_id: string | null;
  source: "threadsgate" | "native";
  media_type: string | null;
  text: string;
  topic_tag: string | null;
  permalink: string | null;
  published_at: string;
  insights_json: string | null;
  insights_updated_at: string | null;
  synced_at: string;
}

export interface AccountProfileRow {
  brand_id: string;
  followers_count: number | null;
  profile_views_30d: number | null;
  link_clicks_30d: number | null;
  raw_json: string | null;
  updated_at: string;
}

export interface RadarRunRow {
  id: string;
  brand_id: string;
  run_at: string;
  market: string | null;
  summary: string | null;
  topics_json: string;
  candidate_group: string | null;
  created_by: string;
  created_at: string;
}

export type RadarDraftRequestStatus = "PENDING" | "FULFILLED" | "CANCELLED";

export interface RadarDraftRequestRow {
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

export interface WebAnalyticsSnapshotRow {
  brand_id: string;
  window_days: number;
  site_url: string | null;
  source_mode: "pull" | "push";
  payload_json: string;
  fetched_at: string;
  error: string | null;
}

export interface Store {
  getBrand(id: string): Promise<BrandRow | null>;
  listBrands(): Promise<BrandSummary[]>;
  listConnectedBrands(): Promise<BrandRow[]>;
  /** Create a brand whose active policy is not yet acknowledged by a human. No-op if it exists. */
  createBrand(b: Pick<BrandRow, "id" | "display_name" | "timezone" | "policy_json" | "policy_sha256">, now: string): Promise<boolean>;
  /** Record a proposed policy; the active policy is untouched until a human acknowledges it. */
  proposePolicy(id: string, policyJson: string, sha: string, now: string): Promise<void>;
  /**
   * Hash-bound acknowledgement. Promotes the pending policy when `sha` equals it, or
   * acknowledges an unacknowledged active policy when there is no pending one.
   */
  ackPolicy(id: string, sha: string, promoted: { display_name: string; timezone: string } | null, by: string, at: string): Promise<boolean>;
  rejectPendingPolicy(id: string, sha: string, at: string): Promise<boolean>;
  updateLint(postId: string, lintJson: string, policySha: string): Promise<void>;
  setBrandToken(
    id: string,
    t: { token_ciphertext: string; token_iv: string; token_expires_at: string; token_refreshed_at: string; threads_user_id?: string; threads_username?: string | null },
    now: string,
  ): Promise<void>;
  setBrandWebAnalytics(
    id: string,
    cfg: { web_analytics_url: string | null; web_analytics_token_ciphertext: string | null; web_analytics_token_iv: string | null },
    now: string,
  ): Promise<void>;
  listBrandsNeedingRefresh(refreshedBefore: string): Promise<BrandRow[]>;

  insertPost(p: PostRow): Promise<void>;
  getPost(id: string): Promise<PostRow | null>;
  listPosts(brandId: string, fromIso: string, toIso: string): Promise<PostRow[]>;
  /** Replace content and reset to DRAFT (voids approval). Only from DRAFT/APPROVED/REVOKED/FAILED. */
  updateContent(id: string, u: ContentUpdate): Promise<boolean>;
  /** Lock approval iff current hash equals `sha` and status is DRAFT. */
  approve(id: string, sha: string, by: string, at: string): Promise<boolean>;
  revoke(id: string, at: string): Promise<boolean>;
  /** Revoke all remaining DRAFT siblings in the same (brand_id, candidate_group) when one option is picked. */
  revokeCandidateSiblings(brandId: string, candidateGroup: string, chosenId: string, at: string): Promise<PostRow[]>;
  /** FAILED/REVOKED -> DRAFT with content unchanged; a fresh approval is required. */
  reopen(id: string, at: string): Promise<boolean>;
  /**
   * Human "publish now": move the slot to `at` so the post is due immediately (status stays APPROVED,
   * so the regular atomic `claim` still decides who publishes it).
   *  - approver = null  : requires status APPROVED and approved_sha256 = content_sha256 = `sha`
   *  - approver = email : requires status DRAFT and content_sha256 = `sha`; approves and expedites atomically
   */
  expedite(id: string, sha: string, approver: string | null, at: string): Promise<boolean>;
  listDue(nowIso: string, limit: number): Promise<PostRow[]>;
  /** Posts left in PUBLISHING (worker crash / timeout) since before `updatedBefore`. */
  listStuckPublishing(updatedBefore: string): Promise<PostRow[]>;
  /** APPROVED -> PUBLISHING, increments attempt_count. Returns false if lost the race. */
  claim(id: string, at: string): Promise<boolean>;
  saveProgress(id: string, publishedJson: string, at: string): Promise<void>;
  finish(id: string, status: PostStatus, lastError: string | null, at: string): Promise<void>;
  releaseForRetry(id: string, lastError: string, at: string): Promise<void>;
  countPublishedSince(brandId: string, sinceIso: string): Promise<number>;
  updateInsights(postId: string, insightsJson: string, at: string): Promise<void>;
  listPublishedForInsights(brandId: string | null, sinceIso: string, limit: number): Promise<PostRow[]>;

  upsertAccountPost(row: AccountPostRow): Promise<void>;
  listAccountPosts(brandId: string, sinceIso: string, limit: number): Promise<AccountPostRow[]>;
  upsertAccountProfile(row: AccountProfileRow): Promise<void>;
  getAccountProfile(brandId: string): Promise<AccountProfileRow | null>;

  insertRadarRun(row: RadarRunRow): Promise<void>;
  listRadarRuns(brandId: string, limit: number): Promise<RadarRunRow[]>;

  insertRadarDraftRequest(row: RadarDraftRequestRow): Promise<void>;
  getRadarDraftRequest(id: string): Promise<RadarDraftRequestRow | null>;
  listRadarDraftRequests(brandId: string, status: RadarDraftRequestStatus | null, limit: number): Promise<RadarDraftRequestRow[]>;
  updateRadarDraftRequestStatus(
    id: string,
    expectedStatus: RadarDraftRequestStatus,
    nextStatus: RadarDraftRequestStatus,
    fulfilledPostId: string | null,
    at: string,
  ): Promise<boolean>;

  upsertWebAnalyticsSnapshot(row: WebAnalyticsSnapshotRow): Promise<void>;
  getWebAnalyticsSnapshot(brandId: string, windowDays: number): Promise<WebAnalyticsSnapshotRow | null>;

  audit(e: AuditEntry): Promise<void>;
  listAudit(postId: string): Promise<AuditEntry[]>;
}

export class D1Store implements Store {
  constructor(private readonly db: D1Database) {}

  async getBrand(id: string): Promise<BrandRow | null> {
    return this.db.prepare("SELECT * FROM brands WHERE id = ?").bind(id).first<BrandRow>();
  }

  async listBrands(): Promise<BrandSummary[]> {
    const r = await this.db
      .prepare(
        `SELECT b.id, b.display_name, b.timezone, b.threads_username,
                (b.token_ciphertext IS NOT NULL) AS connected,
                (b.policy_acked_at IS NOT NULL) AS policy_acked,
                (b.pending_policy_sha256 IS NOT NULL) AS has_pending_policy,
                COALESCE(SUM(CASE WHEN p.status = 'DRAFT' THEN 1 ELSE 0 END), 0) AS draft_count,
                COALESCE(SUM(CASE WHEN p.status = 'APPROVED' THEN 1 ELSE 0 END), 0) AS approved_count
         FROM brands b
         LEFT JOIN posts p ON p.brand_id = b.id
         GROUP BY b.id
         ORDER BY b.display_name ASC, b.id ASC`,
      )
      .all<{
        id: string;
        display_name: string;
        timezone: string;
        threads_username: string | null;
        connected: number;
        policy_acked: number;
        has_pending_policy: number;
        draft_count: number;
        approved_count: number;
      }>();
    return r.results.map((row) => ({
      id: row.id,
      display_name: row.display_name,
      timezone: row.timezone,
      threads_username: row.threads_username,
      connected: Boolean(row.connected),
      policy_acked: Boolean(row.policy_acked),
      has_pending_policy: Boolean(row.has_pending_policy),
      draft_count: Number(row.draft_count),
      approved_count: Number(row.approved_count),
    }));
  }

  async createBrand(
    b: Pick<BrandRow, "id" | "display_name" | "timezone" | "policy_json" | "policy_sha256">,
    now: string,
  ): Promise<boolean> {
    const r = await this.db
      .prepare(
        `INSERT INTO brands (id, display_name, timezone, policy_json, policy_sha256, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO NOTHING`,
      )
      .bind(b.id, b.display_name, b.timezone, b.policy_json, b.policy_sha256, now, now)
      .run();
    return r.meta.changes === 1;
  }

  async proposePolicy(id: string, policyJson: string, sha: string, now: string): Promise<void> {
    await this.db
      .prepare("UPDATE brands SET pending_policy_json = ?, pending_policy_sha256 = ?, pending_since = ?, updated_at = ? WHERE id = ?")
      .bind(policyJson, sha, now, now, id)
      .run();
  }

  async ackPolicy(id: string, sha: string, promoted: { display_name: string; timezone: string } | null, by: string, at: string): Promise<boolean> {
    const r = promoted
      ? await this.db
          .prepare(
            `UPDATE brands SET policy_json = pending_policy_json, policy_sha256 = pending_policy_sha256,
               display_name = ?, timezone = ?, pending_policy_json = NULL, pending_policy_sha256 = NULL, pending_since = NULL,
               policy_acked_by = ?, policy_acked_at = ?, updated_at = ?
             WHERE id = ? AND pending_policy_sha256 = ?`,
          )
          .bind(promoted.display_name, promoted.timezone, by, at, at, id, sha)
          .run()
      : await this.db
          .prepare(
            `UPDATE brands SET policy_acked_by = ?, policy_acked_at = ?, updated_at = ?
             WHERE id = ? AND pending_policy_sha256 IS NULL AND policy_acked_at IS NULL AND policy_sha256 = ?`,
          )
          .bind(by, at, at, id, sha)
          .run();
    return r.meta.changes === 1;
  }

  async rejectPendingPolicy(id: string, sha: string, at: string): Promise<boolean> {
    const r = await this.db
      .prepare(
        `UPDATE brands SET pending_policy_json = NULL, pending_policy_sha256 = NULL, pending_since = NULL, updated_at = ?
         WHERE id = ? AND pending_policy_sha256 = ?`,
      )
      .bind(at, id, sha)
      .run();
    return r.meta.changes === 1;
  }

  async updateLint(postId: string, lintJson: string, policySha: string): Promise<void> {
    await this.db.prepare("UPDATE posts SET lint_json = ?, policy_sha256 = ? WHERE id = ?").bind(lintJson, policySha, postId).run();
  }

  async setBrandToken(
    id: string,
    t: { token_ciphertext: string; token_iv: string; token_expires_at: string; token_refreshed_at: string; threads_user_id?: string; threads_username?: string | null },
    now: string,
  ): Promise<void> {
    await this.db
      .prepare(
        `UPDATE brands SET token_ciphertext = ?, token_iv = ?, token_expires_at = ?, token_refreshed_at = ?,
           threads_user_id = COALESCE(?, threads_user_id), threads_username = COALESCE(?, threads_username), updated_at = ?
         WHERE id = ?`,
      )
      .bind(t.token_ciphertext, t.token_iv, t.token_expires_at, t.token_refreshed_at, t.threads_user_id ?? null, t.threads_username ?? null, now, id)
      .run();
  }

  async listBrandsNeedingRefresh(refreshedBefore: string): Promise<BrandRow[]> {
    const r = await this.db
      .prepare("SELECT * FROM brands WHERE token_ciphertext IS NOT NULL AND token_refreshed_at < ?")
      .bind(refreshedBefore)
      .all<BrandRow>();
    return r.results;
  }

  async insertPost(p: PostRow): Promise<void> {
    await this.db
      .prepare(
        `INSERT INTO posts (id, brand_id, batch_id, candidate_group, reviewer_note, scheduled_at, status, segments_json,
           is_made_with_ai, topic_tag, content_sha256, approved_sha256, approved_by, approved_at, lint_json, policy_sha256,
           attempt_count, last_error, published_json, created_by, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        p.id, p.brand_id, p.batch_id, p.candidate_group, p.reviewer_note, p.scheduled_at, p.status, p.segments_json,
        p.is_made_with_ai, p.topic_tag, p.content_sha256, p.approved_sha256, p.approved_by, p.approved_at, p.lint_json,
        p.policy_sha256, p.attempt_count, p.last_error, p.published_json, p.created_by, p.created_at, p.updated_at,
      )
      .run();
  }

  async getPost(id: string): Promise<PostRow | null> {
    return this.db.prepare("SELECT * FROM posts WHERE id = ?").bind(id).first<PostRow>();
  }

  async listPosts(brandId: string, fromIso: string, toIso: string): Promise<PostRow[]> {
    const r = await this.db
      .prepare("SELECT * FROM posts WHERE brand_id = ? AND scheduled_at >= ? AND scheduled_at < ? ORDER BY scheduled_at ASC, created_at ASC, id ASC")
      .bind(brandId, fromIso, toIso)
      .all<PostRow>();
    return r.results;
  }

  async updateContent(id: string, u: ContentUpdate): Promise<boolean> {
    const r = await this.db
      .prepare(
        `UPDATE posts SET segments_json = ?, content_sha256 = ?, lint_json = ?, is_made_with_ai = ?, topic_tag = ?,
           reviewer_note = ?, scheduled_at = ?, policy_sha256 = ?, status = 'DRAFT', approved_sha256 = NULL, approved_by = NULL,
           approved_at = NULL, updated_at = ?
         WHERE id = ? AND status IN ('DRAFT','APPROVED','REVOKED','FAILED')`,
      )
      .bind(u.segments_json, u.content_sha256, u.lint_json, u.is_made_with_ai, u.topic_tag, u.reviewer_note, u.scheduled_at, u.policy_sha256, u.updated_at, id)
      .run();
    return r.meta.changes === 1;
  }

  async approve(id: string, sha: string, by: string, at: string): Promise<boolean> {
    const r = await this.db
      .prepare(
        `UPDATE posts SET status = 'APPROVED', approved_sha256 = content_sha256, approved_by = ?, approved_at = ?, updated_at = ?
         WHERE id = ? AND status = 'DRAFT' AND content_sha256 = ?`,
      )
      .bind(by, at, at, id, sha)
      .run();
    return r.meta.changes === 1;
  }

  async revoke(id: string, at: string): Promise<boolean> {
    const r = await this.db
      .prepare(
        `UPDATE posts SET status = 'REVOKED', approved_sha256 = NULL, approved_by = NULL, approved_at = NULL, updated_at = ?
         WHERE id = ? AND status IN ('DRAFT','APPROVED','FAILED')`,
      )
      .bind(at, id)
      .run();
    return r.meta.changes === 1;
  }

  async revokeCandidateSiblings(brandId: string, candidateGroup: string, chosenId: string, at: string): Promise<PostRow[]> {
    const r = await this.db
      .prepare("SELECT * FROM posts WHERE brand_id = ? AND candidate_group = ? AND id != ? AND status = 'DRAFT' ORDER BY id ASC")
      .bind(brandId, candidateGroup, chosenId)
      .all<PostRow>();
    const revoked: PostRow[] = [];
    for (const sib of r.results) {
      const upd = await this.db
        .prepare(
          `UPDATE posts SET status = 'REVOKED', approved_sha256 = NULL, approved_by = NULL, approved_at = NULL, updated_at = ?
           WHERE id = ? AND status = 'DRAFT'`,
        )
        .bind(at, sib.id)
        .run();
      if (upd.meta.changes === 1) {
        revoked.push({ ...sib, status: "REVOKED", approved_sha256: null, approved_by: null, approved_at: null, updated_at: at });
      }
    }
    return revoked;
  }

  async reopen(id: string, at: string): Promise<boolean> {
    const r = await this.db
      .prepare(
        `UPDATE posts SET status = 'DRAFT', approved_sha256 = NULL, approved_by = NULL, approved_at = NULL, updated_at = ?
         WHERE id = ? AND status IN ('FAILED','REVOKED')`,
      )
      .bind(at, id)
      .run();
    return r.meta.changes === 1;
  }

  async expedite(id: string, sha: string, approver: string | null, at: string): Promise<boolean> {
    const r = approver
      ? await this.db
          .prepare(
            `UPDATE posts SET status = 'APPROVED', approved_sha256 = content_sha256, approved_by = ?, approved_at = ?,
               scheduled_at = ?, updated_at = ?
             WHERE id = ? AND status = 'DRAFT' AND content_sha256 = ?`,
          )
          .bind(approver, at, at, at, id, sha)
          .run()
      : await this.db
          .prepare(
            `UPDATE posts SET scheduled_at = ?, updated_at = ?
             WHERE id = ? AND status = 'APPROVED' AND approved_sha256 = ? AND content_sha256 = ?`,
          )
          .bind(at, at, id, sha, sha)
          .run();
    return r.meta.changes === 1;
  }

  async listStuckPublishing(updatedBefore: string): Promise<PostRow[]> {
    const r = await this.db
      .prepare("SELECT * FROM posts WHERE status = 'PUBLISHING' AND updated_at < ?")
      .bind(updatedBefore)
      .all<PostRow>();
    return r.results;
  }

  async listDue(nowIso: string, limit: number): Promise<PostRow[]> {
    const r = await this.db
      .prepare("SELECT * FROM posts WHERE status = 'APPROVED' AND scheduled_at <= ? ORDER BY scheduled_at ASC LIMIT ?")
      .bind(nowIso, limit)
      .all<PostRow>();
    return r.results;
  }

  async claim(id: string, at: string): Promise<boolean> {
    const r = await this.db
      .prepare("UPDATE posts SET status = 'PUBLISHING', attempt_count = attempt_count + 1, updated_at = ? WHERE id = ? AND status = 'APPROVED'")
      .bind(at, id)
      .run();
    return r.meta.changes === 1;
  }

  async saveProgress(id: string, publishedJson: string, at: string): Promise<void> {
    await this.db.prepare("UPDATE posts SET published_json = ?, updated_at = ? WHERE id = ?").bind(publishedJson, at, id).run();
  }

  async finish(id: string, status: PostStatus, lastError: string | null, at: string): Promise<void> {
    await this.db.prepare("UPDATE posts SET status = ?, last_error = ?, updated_at = ? WHERE id = ?").bind(status, lastError, at, id).run();
  }

  async releaseForRetry(id: string, lastError: string, at: string): Promise<void> {
    await this.db
      .prepare("UPDATE posts SET status = 'APPROVED', last_error = ?, updated_at = ? WHERE id = ? AND status = 'PUBLISHING'")
      .bind(lastError, at, id)
      .run();
  }

  async countPublishedSince(brandId: string, sinceIso: string): Promise<number> {
    const r = await this.db
      .prepare("SELECT COUNT(*) AS n FROM posts WHERE brand_id = ? AND status IN ('PUBLISHED','RECONCILE_MISMATCH') AND updated_at >= ?")
      .bind(brandId, sinceIso)
      .first<{ n: number }>();
    return r?.n ?? 0;
  }

  async updateInsights(postId: string, insightsJson: string, at: string): Promise<void> {
    await this.db
      .prepare("UPDATE posts SET insights_json = ?, insights_updated_at = ? WHERE id = ?")
      .bind(insightsJson, at, postId)
      .run();
  }

  async listPublishedForInsights(brandId: string | null, sinceIso: string, limit: number): Promise<PostRow[]> {
    const r =
      brandId !== null
        ? await this.db
            .prepare(
              `SELECT * FROM posts
               WHERE brand_id = ? AND status IN ('PUBLISHED','RECONCILE_MISMATCH') AND scheduled_at >= ?
               ORDER BY scheduled_at DESC, id DESC LIMIT ?`,
            )
            .bind(brandId, sinceIso, limit)
            .all<PostRow>()
        : await this.db
            .prepare(
              `SELECT * FROM posts
               WHERE status IN ('PUBLISHED','RECONCILE_MISMATCH') AND scheduled_at >= ?
               ORDER BY COALESCE(insights_updated_at, '') ASC, scheduled_at DESC, id DESC LIMIT ?`,
            )
            .bind(sinceIso, limit)
            .all<PostRow>();
    return r.results;
  }

  async audit(e: AuditEntry): Promise<void> {
    await this.db
      .prepare("INSERT INTO audit_log (brand_id, post_id, actor, action, content_sha256, detail_json, at) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .bind(e.brand_id, e.post_id, e.actor, e.action, e.content_sha256 ?? null, JSON.stringify(e.detail ?? {}), e.at)
      .run();
  }

  async listAudit(postId: string): Promise<AuditEntry[]> {
    const r = await this.db
      .prepare("SELECT brand_id, post_id, actor, action, content_sha256, detail_json, at FROM audit_log WHERE post_id = ? ORDER BY id ASC")
      .bind(postId)
      .all<{ brand_id: string | null; post_id: string | null; actor: string; action: string; content_sha256: string | null; detail_json: string; at: string }>();
    return r.results.map((row) => ({ ...row, detail: JSON.parse(row.detail_json) as Record<string, unknown> }));
  }

  async listConnectedBrands(): Promise<BrandRow[]> {
    const r = await this.db
      .prepare("SELECT * FROM brands WHERE token_ciphertext IS NOT NULL OR web_analytics_url IS NOT NULL ORDER BY id ASC")
      .all<BrandRow>();
    return r.results;
  }

  async setBrandWebAnalytics(
    id: string,
    cfg: { web_analytics_url: string | null; web_analytics_token_ciphertext: string | null; web_analytics_token_iv: string | null },
    now: string,
  ): Promise<void> {
    await this.db
      .prepare(
        `UPDATE brands
         SET web_analytics_url = ?, web_analytics_token_ciphertext = ?, web_analytics_token_iv = ?, updated_at = ?
         WHERE id = ?`,
      )
      .bind(cfg.web_analytics_url, cfg.web_analytics_token_ciphertext, cfg.web_analytics_token_iv, now, id)
      .run();
  }

  async upsertAccountPost(row: AccountPostRow): Promise<void> {
    await this.db
      .prepare(
        `INSERT INTO account_posts (brand_id, media_id, managed_post_id, source, media_type, text, topic_tag, permalink, published_at, insights_json, insights_updated_at, synced_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(brand_id, media_id) DO UPDATE SET
           managed_post_id = COALESCE(excluded.managed_post_id, account_posts.managed_post_id),
           source = CASE WHEN excluded.source = 'threadsgate' OR account_posts.source = 'threadsgate' THEN 'threadsgate' ELSE 'native' END,
           media_type = COALESCE(excluded.media_type, account_posts.media_type),
           text = CASE WHEN length(excluded.text) > 0 THEN excluded.text ELSE account_posts.text END,
           topic_tag = COALESCE(excluded.topic_tag, account_posts.topic_tag),
           permalink = COALESCE(excluded.permalink, account_posts.permalink),
           published_at = excluded.published_at,
           insights_json = COALESCE(excluded.insights_json, account_posts.insights_json),
           insights_updated_at = COALESCE(excluded.insights_updated_at, account_posts.insights_updated_at),
           synced_at = excluded.synced_at`,
      )
      .bind(
        row.brand_id,
        row.media_id,
        row.managed_post_id,
        row.source,
        row.media_type,
        row.text,
        row.topic_tag,
        row.permalink,
        row.published_at,
        row.insights_json,
        row.insights_updated_at,
        row.synced_at,
      )
      .run();
  }

  async listAccountPosts(brandId: string, sinceIso: string, limit: number): Promise<AccountPostRow[]> {
    const r = await this.db
      .prepare(
        `SELECT * FROM account_posts
         WHERE brand_id = ? AND published_at >= ?
         ORDER BY published_at DESC, media_id DESC LIMIT ?`,
      )
      .bind(brandId, sinceIso, limit)
      .all<AccountPostRow>();
    return r.results;
  }

  async upsertAccountProfile(row: AccountProfileRow): Promise<void> {
    await this.db
      .prepare(
        `INSERT INTO account_profiles (brand_id, followers_count, profile_views_30d, link_clicks_30d, raw_json, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(brand_id) DO UPDATE SET
           followers_count = COALESCE(excluded.followers_count, account_profiles.followers_count),
           profile_views_30d = COALESCE(excluded.profile_views_30d, account_profiles.profile_views_30d),
           link_clicks_30d = COALESCE(excluded.link_clicks_30d, account_profiles.link_clicks_30d),
           raw_json = COALESCE(excluded.raw_json, account_profiles.raw_json),
           updated_at = excluded.updated_at`,
      )
      .bind(row.brand_id, row.followers_count, row.profile_views_30d, row.link_clicks_30d, row.raw_json, row.updated_at)
      .run();
  }

  async getAccountProfile(brandId: string): Promise<AccountProfileRow | null> {
    return this.db.prepare("SELECT * FROM account_profiles WHERE brand_id = ?").bind(brandId).first<AccountProfileRow>();
  }

  async insertRadarRun(row: RadarRunRow): Promise<void> {
    await this.db
      .prepare(
        `INSERT INTO radar_runs (id, brand_id, run_at, market, summary, topics_json, candidate_group, created_by, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           run_at = excluded.run_at,
           market = excluded.market,
           summary = excluded.summary,
           topics_json = excluded.topics_json,
           candidate_group = excluded.candidate_group`,
      )
      .bind(row.id, row.brand_id, row.run_at, row.market, row.summary, row.topics_json, row.candidate_group, row.created_by, row.created_at)
      .run();
  }

  async listRadarRuns(brandId: string, limit: number): Promise<RadarRunRow[]> {
    const r = await this.db
      .prepare("SELECT * FROM radar_runs WHERE brand_id = ? ORDER BY run_at DESC, created_at DESC LIMIT ?")
      .bind(brandId, limit)
      .all<RadarRunRow>();
    return r.results;
  }

  async insertRadarDraftRequest(row: RadarDraftRequestRow): Promise<void> {
    await this.db
      .prepare(
        `INSERT INTO radar_draft_requests (
           id, brand_id, radar_run_id, topic_title, angle, market, source_name,
           source_url, published_at, human_note, status, requested_by, requested_at,
           fulfilled_post_id, fulfilled_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        row.id,
        row.brand_id,
        row.radar_run_id,
        row.topic_title,
        row.angle,
        row.market,
        row.source_name,
        row.source_url,
        row.published_at,
        row.human_note,
        row.status,
        row.requested_by,
        row.requested_at,
        row.fulfilled_post_id,
        row.fulfilled_at,
      )
      .run();
  }

  async getRadarDraftRequest(id: string): Promise<RadarDraftRequestRow | null> {
    return this.db.prepare("SELECT * FROM radar_draft_requests WHERE id = ?").bind(id).first<RadarDraftRequestRow>();
  }

  async listRadarDraftRequests(brandId: string, status: RadarDraftRequestStatus | null, limit: number): Promise<RadarDraftRequestRow[]> {
    if (status) {
      const r = await this.db
        .prepare(
          `SELECT * FROM radar_draft_requests
           WHERE brand_id = ? AND status = ?
           ORDER BY requested_at DESC, id DESC LIMIT ?`,
        )
        .bind(brandId, status, limit)
        .all<RadarDraftRequestRow>();
      return r.results;
    }
    const r = await this.db
      .prepare(
        `SELECT * FROM radar_draft_requests
         WHERE brand_id = ?
         ORDER BY requested_at DESC, id DESC LIMIT ?`,
      )
      .bind(brandId, limit)
      .all<RadarDraftRequestRow>();
    return r.results;
  }

  async updateRadarDraftRequestStatus(
    id: string,
    expectedStatus: RadarDraftRequestStatus,
    nextStatus: RadarDraftRequestStatus,
    fulfilledPostId: string | null,
    at: string,
  ): Promise<boolean> {
    const r =
      nextStatus === "FULFILLED"
        ? await this.db
            .prepare(
              `UPDATE radar_draft_requests
               SET status = ?, fulfilled_post_id = ?, fulfilled_at = ?
               WHERE id = ? AND status = ?`,
            )
            .bind(nextStatus, fulfilledPostId, at, id, expectedStatus)
            .run()
        : await this.db
            .prepare(
              `UPDATE radar_draft_requests
               SET status = ?
               WHERE id = ? AND status = ?`,
            )
            .bind(nextStatus, id, expectedStatus)
            .run();
    return (r.meta?.changes ?? 0) > 0;
  }

  async upsertWebAnalyticsSnapshot(row: WebAnalyticsSnapshotRow): Promise<void> {
    await this.db
      .prepare(
        `INSERT INTO web_analytics_snapshots (brand_id, window_days, site_url, source_mode, payload_json, fetched_at, error)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(brand_id, window_days) DO UPDATE SET
           site_url = excluded.site_url,
           source_mode = excluded.source_mode,
           payload_json = excluded.payload_json,
           fetched_at = excluded.fetched_at,
           error = excluded.error`,
      )
      .bind(row.brand_id, row.window_days, row.site_url, row.source_mode, row.payload_json, row.fetched_at, row.error)
      .run();
  }

  async getWebAnalyticsSnapshot(brandId: string, windowDays: number): Promise<WebAnalyticsSnapshotRow | null> {
    const exact = await this.db
      .prepare("SELECT * FROM web_analytics_snapshots WHERE brand_id = ? AND window_days = ?")
      .bind(brandId, windowDays)
      .first<WebAnalyticsSnapshotRow>();
    if (exact) return exact;
    return this.db
      .prepare("SELECT * FROM web_analytics_snapshots WHERE brand_id = ? ORDER BY fetched_at DESC LIMIT 1")
      .bind(brandId)
      .first<WebAnalyticsSnapshotRow>();
  }
}
