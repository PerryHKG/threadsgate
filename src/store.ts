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

export interface Store {
  getBrand(id: string): Promise<BrandRow | null>;
  listBrands(): Promise<BrandSummary[]>;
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
}
