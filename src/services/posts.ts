/**
 * Post lifecycle use-cases (transport-agnostic, unit-testable):
 *   agent  : ingestBatch, editPost (DRAFT only)
 *   human  : editPost (any pre-publish state; voids approval), approvePost, revokePost, reopenPost, publishNowPost
 * Separation of duties is enforced here, not in the UI.
 */
import { canonicalPostHash, sha256Hex, type MediaRef, type Segment } from "../core/hash";
import { hasBlocking, lintSegments, type LintFinding } from "../core/lint";
import { parseBrandPolicy, policyHash, type BrandPolicy } from "../core/policy";
import { isOnSlot, slotToUtcIso } from "../core/schedule";
import { normalizeNewlines } from "../core/text";
import type { Principal } from "../lib/auth";
import type { BrandRow, PostRow, Store } from "../store";
import { parseStoredInsights } from "./insights";
import { dailyCapStatus, publishOne, type PublishOutcome, type PublisherDeps } from "./publisher";

export class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly detail?: unknown,
  ) {
    super(message);
  }
}

export interface PostDeps {
  store: Store;
  now(): Date;
  mediaExists(m: MediaRef): Promise<boolean>;
}

const SHA_RE = /^[a-f0-9]{64}$/;
const EXTS = new Set(["png", "jpg", "webp"]);
const MAX_SEGMENTS = 10;
const TOPIC_TAG_RE = /^[^.&]{1,50}$/u; // Threads: 1–50 chars, no periods or ampersands

function actorOf(p: Principal): string {
  return p.kind === "agent" ? "agent" : p.email;
}

export function parseSegments(raw: unknown): Segment[] {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > MAX_SEGMENTS) {
    throw new HttpError(400, "BAD_SEGMENTS", `segments must be an array of 1..${MAX_SEGMENTS}`);
  }
  return raw.map((s, i) => {
    if (!s || typeof s !== "object" || typeof (s as { text?: unknown }).text !== "string") {
      throw new HttpError(400, "BAD_SEGMENTS", `segment ${i}: text must be a string`);
    }
    const mediaRaw = (s as { media?: unknown }).media ?? [];
    if (!Array.isArray(mediaRaw)) throw new HttpError(400, "BAD_SEGMENTS", `segment ${i}: media must be an array`);
    const media: MediaRef[] = mediaRaw.map((m, j) => {
      const r = (m ?? {}) as Record<string, unknown>;
      if (typeof r.sha256 !== "string" || !SHA_RE.test(r.sha256) || typeof r.ext !== "string" || !EXTS.has(r.ext)) {
        throw new HttpError(400, "BAD_MEDIA_REF", `segment ${i} media ${j}: need sha256 (hex) and ext png|jpg|webp`);
      }
      const ref: MediaRef = { sha256: r.sha256, ext: r.ext as MediaRef["ext"] };
      if (typeof r.alt_text === "string" && r.alt_text.length > 0) ref.alt_text = normalizeNewlines(r.alt_text);
      return ref;
    });
    return { text: normalizeNewlines((s as { text: string }).text), media };
  });
}

function parseTopicTag(v: unknown): string | null {
  if (v === undefined || v === null || v === "") return null;
  if (typeof v !== "string" || !TOPIC_TAG_RE.test(v)) throw new HttpError(400, "BAD_TOPIC_TAG", "topic_tag: 1–50 chars, no '.' or '&'");
  return v;
}

const CANDIDATE_GROUP_RE = /^[\w.-]{1,64}$/;
const MAX_REVIEWER_NOTE = 2000;

function parseCandidateGroup(v: unknown): string | null {
  if (v === undefined || v === null || v === "") return null;
  if (typeof v !== "string" || !CANDIDATE_GROUP_RE.test(v)) {
    throw new HttpError(400, "BAD_CANDIDATE_GROUP", "candidate_group: 1–64 chars [A-Za-z0-9_.-]");
  }
  return v;
}

function parseReviewerNote(v: unknown): string | null {
  if (v === undefined || v === null || v === "") return null;
  if (typeof v !== "string") throw new HttpError(400, "BAD_REVIEWER_NOTE", "reviewer_note must be a string");
  const normalized = normalizeNewlines(v).trim();
  if (!normalized) return null;
  if (normalized.length > MAX_REVIEWER_NOTE) {
    throw new HttpError(400, "BAD_REVIEWER_NOTE", `reviewer_note must be <= ${MAX_REVIEWER_NOTE} chars`);
  }
  return normalized;
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

function resolveSchedule(input: Record<string, unknown>, policy: BrandPolicy, now: Date, enforcePolicySlots: boolean, fallbackIso?: string): string {
  let iso: string;
  if (input.local_date !== undefined || input.slot !== undefined) {
    const fb = fallbackIso ? slotFromExisting(fallbackIso, policy.timezone) : null;
    const localDate = input.local_date !== undefined ? input.local_date : fb?.date;
    const slot = input.slot !== undefined ? input.slot : fb?.time;
    if (typeof localDate !== "string" || !DATE_RE.test(localDate) || typeof slot !== "string" || !TIME_RE.test(slot)) {
      throw new HttpError(400, "BAD_SCHEDULE", "local_date must be YYYY-MM-DD and slot must be HH:MM (00:00–23:59)");
    }
    if (enforcePolicySlots && !policy.slots.includes(slot)) {
      throw new HttpError(422, "SLOT_NOT_ALLOWED", `slot ${slot} is not one of ${policy.slots.join(", ")}`);
    }
    try {
      iso = slotToUtcIso(localDate, slot, policy.timezone);
    } catch {
      throw new HttpError(400, "BAD_SCHEDULE", "invalid calendar date or slot");
    }
  } else if (typeof input.scheduled_at === "string" && !Number.isNaN(Date.parse(input.scheduled_at))) {
    iso = new Date(input.scheduled_at).toISOString();
    if (enforcePolicySlots && !isOnSlot(iso, policy.slots, policy.timezone)) {
      throw new HttpError(422, "SLOT_NOT_ALLOWED", `scheduled_at does not land on a brand slot (${policy.timezone})`);
    }
  } else {
    throw new HttpError(400, "BAD_SCHEDULE", "provide local_date + slot, or scheduled_at (ISO-8601)");
  }
  if (Date.parse(iso) <= now.getTime()) throw new HttpError(422, "SCHEDULE_IN_PAST", `schedule ${iso} is in the past`);
  return iso;
}

function slotFromExisting(iso: string, timeZone: string): { date: string; time: string } {
  const date = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(iso));
  const time = new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(iso));
  return { date, time };
}

async function checkMedia(deps: PostDeps, segments: Segment[]): Promise<void> {
  for (const s of segments) {
    for (const m of s.media) {
      if (!(await deps.mediaExists(m))) {
        throw new HttpError(422, "MEDIA_NOT_FOUND", `media ${m.sha256}.${m.ext} not uploaded`);
      }
    }
  }
}

async function brandPolicy(store: Store, brandId: string): Promise<{ policy: BrandPolicy; sha: string }> {
  const b = await store.getBrand(brandId);
  if (!b) throw new HttpError(404, "BRAND_NOT_FOUND", `brand ${brandId} not registered`);
  return { policy: parseBrandPolicy(JSON.parse(b.policy_json)), sha: b.policy_sha256 };
}

export interface PolicyState {
  brand_id: string;
  /** Policy the gates enforce right now. */
  active_sha256: string;
  /** Proposal awaiting a human decision (null if none). */
  pending_sha256: string | null;
  /** False until a human has acknowledged the active policy; approvals are blocked meanwhile. */
  acked: boolean;
}

function policyState(b: BrandRow): PolicyState {
  return { brand_id: b.id, active_sha256: b.policy_sha256, pending_sha256: b.pending_policy_sha256, acked: b.policy_acked_at !== null };
}

/**
 * Propose a brand policy. The maker never changes the checker's rulebook directly:
 *  - new brand      -> becomes the active policy, but UNACKNOWLEDGED (approvals blocked until a human acks)
 *  - same as active -> no-op
 *  - different      -> stored as the pending proposal (replacing any earlier proposal); active is untouched
 */
export async function upsertPolicy(deps: PostDeps, principal: Principal, raw: unknown): Promise<PolicyState> {
  let policy: BrandPolicy;
  try {
    policy = parseBrandPolicy(raw);
  } catch (e) {
    throw new HttpError(400, "BAD_POLICY", e instanceof Error ? e.message : "invalid policy");
  }
  const sha = await policyHash(policy);
  const at = deps.now().toISOString();
  const json = JSON.stringify(policy);
  const row = { id: policy.brand_id, display_name: policy.display_name, timezone: policy.timezone, policy_json: json, policy_sha256: sha };

  if (await deps.store.createBrand(row, at)) {
    await deps.store.audit({ brand_id: policy.brand_id, post_id: null, actor: actorOf(principal), action: "brand.registered", detail: { policy_sha256: sha }, at });
  } else {
    const existing = await deps.store.getBrand(policy.brand_id);
    if (existing && existing.policy_sha256 !== sha && existing.pending_policy_sha256 !== sha) {
      await deps.store.proposePolicy(policy.brand_id, json, sha, at);
      await deps.store.audit({
        brand_id: policy.brand_id,
        post_id: null,
        actor: actorOf(principal),
        action: "brand.policy_proposed",
        detail: { active: existing.policy_sha256, proposed: sha, replaced_pending: existing.pending_policy_sha256 },
        at,
      });
    }
  }
  const b = await deps.store.getBrand(policy.brand_id);
  if (!b) throw new HttpError(500, "BRAND_WRITE_FAILED", "brand not persisted");
  return policyState(b);
}

/**
 * Human acknowledges the policy they were shown (hash-bound, like post approval).
 * If a proposal is pending, `policy_sha256` must equal it and it is promoted to active;
 * otherwise it must equal the unacknowledged active policy. After promotion, open posts are
 * re-linted against the new rules (status untouched: the publisher's drift gate still applies).
 */
export async function ackPolicy(deps: PostDeps, principal: Principal, brandId: string, body: unknown): Promise<PolicyState> {
  if (principal.kind !== "human") throw new HttpError(403, "HUMAN_ONLY", "only a human approver can acknowledge a policy");
  const sha = (body as { policy_sha256?: unknown } | null)?.policy_sha256;
  if (typeof sha !== "string" || !SHA_RE.test(sha)) throw new HttpError(400, "BAD_HASH", "policy_sha256 required");
  const b = await deps.store.getBrand(brandId);
  if (!b) throw new HttpError(404, "BRAND_NOT_FOUND", `brand ${brandId} not registered`);

  const at = deps.now().toISOString();
  let promoted: BrandPolicy | null = null;
  if (b.pending_policy_json !== null) {
    if (b.pending_policy_sha256 !== sha) throw new HttpError(409, "STALE_VIEW", "the proposed policy changed since you loaded it; reload and review again");
    promoted = parseBrandPolicy(JSON.parse(b.pending_policy_json));
  } else if (b.policy_acked_at !== null) {
    throw new HttpError(409, "NOTHING_TO_ACK", "no pending policy and the active policy is already acknowledged");
  } else if (b.policy_sha256 !== sha) {
    throw new HttpError(409, "STALE_VIEW", "the policy changed since you loaded it; reload and review again");
  }

  const ok = await deps.store.ackPolicy(brandId, sha, promoted ? { display_name: promoted.display_name, timezone: promoted.timezone } : null, principal.email, at);
  if (!ok) throw new HttpError(409, "STALE_VIEW", "policy changed concurrently; reload and review again");

  let relinted = 0;
  if (promoted) {
    for (const p of await deps.store.listPosts(brandId, "0000", "9999")) {
      if (p.status !== "DRAFT" && p.status !== "APPROVED") continue;
      const lint = lintSegments(JSON.parse(p.segments_json) as Segment[], promoted, { isMadeWithAi: p.is_made_with_ai === 1 });
      await deps.store.updateLint(p.id, JSON.stringify(lint), sha);
      relinted++;
    }
  }
  await deps.store.audit({
    brand_id: brandId,
    post_id: null,
    actor: principal.email,
    action: promoted ? "brand.policy_promoted" : "brand.policy_acknowledged",
    detail: { from: b.policy_sha256, to: sha, relinted },
    at,
  });
  const after = await deps.store.getBrand(brandId);
  return policyState(after!);
}

/** Human rejects the pending proposal; the active policy stays as is. */
export async function rejectPolicy(deps: PostDeps, principal: Principal, brandId: string, body: unknown): Promise<PolicyState> {
  if (principal.kind !== "human") throw new HttpError(403, "HUMAN_ONLY", "only a human approver can reject a policy");
  const sha = (body as { policy_sha256?: unknown } | null)?.policy_sha256;
  if (typeof sha !== "string" || !SHA_RE.test(sha)) throw new HttpError(400, "BAD_HASH", "policy_sha256 required");
  const at = deps.now().toISOString();
  if (!(await deps.store.rejectPendingPolicy(brandId, sha, at))) {
    throw new HttpError(409, "STALE_VIEW", "no matching pending policy; reload and review again");
  }
  await deps.store.audit({ brand_id: brandId, post_id: null, actor: principal.email, action: "brand.policy_rejected", detail: { rejected: sha }, at });
  const after = await deps.store.getBrand(brandId);
  return policyState(after!);
}

export interface IngestResult {
  client_ref: string;
  post_id: string;
  candidate_group: string | null;
  status: "created" | "exists";
  scheduled_at: string;
  content_sha256: string;
  lint: LintFinding[];
}

/**
 * Agent pushes a weekly or candidate batch. Idempotent per (brand, batch_id, client_ref).
 * Posts are linted against the ACTIVE policy; a differing `policy` in the batch only becomes a proposal.
 */
export async function ingestBatch(deps: PostDeps, principal: Principal, body: unknown): Promise<{ policy: PolicyState; results: IngestResult[] }> {
  if (principal.kind !== "agent") throw new HttpError(403, "AGENT_ONLY", "batches are submitted by the maker agent");
  const b = (body ?? {}) as Record<string, unknown>;
  if (typeof b.batch_id !== "string" || !/^[\w.-]{1,64}$/.test(b.batch_id)) {
    throw new HttpError(400, "BAD_BATCH_ID", "batch_id: 1–64 chars [A-Za-z0-9_.-]");
  }
  if (!Array.isArray(b.posts) || b.posts.length === 0 || b.posts.length > 100) {
    throw new HttpError(400, "BAD_POSTS", "posts must be an array of 1..100");
  }
  const batchGroup = parseCandidateGroup(b.candidate_group);
  const pstate = await upsertPolicy(deps, principal, b.policy);
  const { brand_id } = pstate;
  const { policy, sha: policySha } = await brandPolicy(deps.store, brand_id);
  const now = deps.now();
  const results: IngestResult[] = [];

  for (const [idx, raw] of (b.posts as unknown[]).entries()) {
    const p = (raw ?? {}) as Record<string, unknown>;
    const clientRef = typeof p.client_ref === "string" && p.client_ref ? p.client_ref : String(idx);
    const id = "p_" + (await sha256Hex(`${brand_id}|${b.batch_id}|${clientRef}`)).slice(0, 24);

    const existing = await deps.store.getPost(id);
    if (existing) {
      results.push({
        client_ref: clientRef,
        post_id: id,
        candidate_group: existing.candidate_group ?? null,
        status: "exists",
        scheduled_at: existing.scheduled_at,
        content_sha256: existing.content_sha256,
        lint: JSON.parse(existing.lint_json) as LintFinding[],
      });
      continue;
    }

    const segments = parseSegments(p.segments);
    await checkMedia(deps, segments);
    const isAi = Boolean(p.is_made_with_ai ?? policy.require_ai_label);
    const topic = parseTopicTag(p.topic_tag);
    const candidateGroup = p.candidate_group !== undefined ? parseCandidateGroup(p.candidate_group) : batchGroup;
    const reviewerNote = parseReviewerNote(p.reviewer_note);
    const scheduledAt = resolveSchedule(p, policy, now, true);
    const lint = lintSegments(segments, policy, { isMadeWithAi: isAi });
    const sha = await canonicalPostHash({ brand_id, segments, is_made_with_ai: isAi, topic_tag: topic });
    const at = now.toISOString();

    const row: PostRow = {
      id,
      brand_id,
      batch_id: b.batch_id,
      candidate_group: candidateGroup,
      reviewer_note: reviewerNote,
      scheduled_at: scheduledAt,
      status: "DRAFT",
      segments_json: JSON.stringify(segments),
      is_made_with_ai: isAi ? 1 : 0,
      topic_tag: topic,
      content_sha256: sha,
      approved_sha256: null,
      approved_by: null,
      approved_at: null,
      lint_json: JSON.stringify(lint),
      policy_sha256: policySha,
      attempt_count: 0,
      last_error: null,
      published_json: "[]",
      created_by: "agent",
      created_at: at,
      updated_at: at,
    };
    await deps.store.insertPost(row);
    await deps.store.audit({
      brand_id,
      post_id: id,
      actor: "agent",
      action: "post.created",
      content_sha256: sha,
      detail: { batch_id: b.batch_id, client_ref: clientRef, ...(candidateGroup ? { candidate_group: candidateGroup } : {}) },
      at,
    });
    results.push({ client_ref: clientRef, post_id: id, candidate_group: candidateGroup, status: "created", scheduled_at: scheduledAt, content_sha256: sha, lint });
  }
  return { policy: pstate, results };
}

async function mustGet(store: Store, id: string): Promise<PostRow> {
  const p = await store.getPost(id);
  if (!p) throw new HttpError(404, "POST_NOT_FOUND", `post ${id} not found`);
  return p;
}

/** Edit content and/or slot. Any edit returns the post to DRAFT (voids approval). */
export async function editPost(deps: PostDeps, principal: Principal, id: string, body: unknown): Promise<PostRow> {
  const post = await mustGet(deps.store, id);
  const editable = principal.kind === "agent" ? ["DRAFT"] : ["DRAFT", "APPROVED", "REVOKED", "FAILED"];
  if (!editable.includes(post.status)) {
    throw new HttpError(409, "NOT_EDITABLE", `${actorOf(principal)} cannot edit a post in status ${post.status}`);
  }
  const b = (body ?? {}) as Record<string, unknown>;
  const { policy, sha: policySha } = await brandPolicy(deps.store, post.brand_id);
  const now = deps.now();

  const segments = b.segments !== undefined ? parseSegments(b.segments) : (JSON.parse(post.segments_json) as Segment[]);
  if (b.segments !== undefined) await checkMedia(deps, segments);
  const isAi = b.is_made_with_ai !== undefined ? Boolean(b.is_made_with_ai) : post.is_made_with_ai === 1;
  const topic = b.topic_tag !== undefined ? parseTopicTag(b.topic_tag) : post.topic_tag;
  const reviewerNote = b.reviewer_note !== undefined ? parseReviewerNote(b.reviewer_note) : (post.reviewer_note ?? null);
  const hasSchedulePatch = b.local_date !== undefined || b.slot !== undefined || b.scheduled_at !== undefined;
  const scheduledAt = hasSchedulePatch ? resolveSchedule(b, policy, now, principal.kind === "agent", post.scheduled_at) : post.scheduled_at;

  const lint = lintSegments(segments, policy, { isMadeWithAi: isAi });
  const sha = await canonicalPostHash({ brand_id: post.brand_id, segments, is_made_with_ai: isAi, topic_tag: topic });
  const at = now.toISOString();
  const ok = await deps.store.updateContent(id, {
    segments_json: JSON.stringify(segments),
    content_sha256: sha,
    lint_json: JSON.stringify(lint),
    is_made_with_ai: isAi ? 1 : 0,
    topic_tag: topic,
    reviewer_note: reviewerNote,
    scheduled_at: scheduledAt,
    policy_sha256: policySha,
    updated_at: at,
  });
  if (!ok) throw new HttpError(409, "NOT_EDITABLE", "post changed state concurrently");
  await deps.store.audit({
    brand_id: post.brand_id,
    post_id: id,
    actor: actorOf(principal),
    action: post.status === "APPROVED" ? "post.edited_approval_voided" : "post.edited",
    content_sha256: sha,
    detail: { from: post.content_sha256, to: sha, schedule_from: post.scheduled_at, schedule_to: scheduledAt },
    at,
  });
  return mustGet(deps.store, id);
}

/**
 * Pick-1-of-N candidate selection: once a human approves or publishes one option in a
 * `candidate_group`, automatically revoke any remaining DRAFT siblings and record an audit trail.
 */
async function dismissCandidateSiblings(deps: PostDeps, post: PostRow, actor: string, via: "approve" | "publish_now", at: string): Promise<number> {
  if (!post.candidate_group) return 0;
  const revoked = await deps.store.revokeCandidateSiblings(post.brand_id, post.candidate_group, post.id, at);
  for (const sib of revoked) {
    await deps.store.audit({
      brand_id: post.brand_id,
      post_id: sib.id,
      actor,
      action: "post.sibling_revoked",
      content_sha256: sib.content_sha256,
      detail: { candidate_group: post.candidate_group, chosen_post_id: post.id, via },
      at,
    });
  }
  return revoked.length;
}

/** "Approve what you saw": the reviewer submits the hash their screen rendered. */
export async function approvePost(deps: PostDeps, principal: Principal, id: string, body: unknown): Promise<PostRow> {
  if (principal.kind !== "human") throw new HttpError(403, "HUMAN_ONLY", "only a human approver can approve");
  const sha = (body as { content_sha256?: unknown } | null)?.content_sha256;
  if (typeof sha !== "string" || !SHA_RE.test(sha)) throw new HttpError(400, "BAD_HASH", "content_sha256 required");

  const post = await mustGet(deps.store, id);
  if (post.status !== "DRAFT") throw new HttpError(409, "NOT_DRAFT", `post is ${post.status}`);
  if (post.content_sha256 !== sha) throw new HttpError(409, "STALE_VIEW", "content changed since you loaded it; reload and review again");
  if (Date.parse(post.scheduled_at) <= deps.now().getTime()) throw new HttpError(422, "SCHEDULE_IN_PAST", "reschedule before approving");

  const brand = await deps.store.getBrand(post.brand_id);
  if (brand && brand.policy_acked_at === null) {
    throw new HttpError(409, "POLICY_UNACKED", "acknowledge the brand policy before approving posts");
  }
  const { policy } = await brandPolicy(deps.store, post.brand_id);
  const lint = lintSegments(JSON.parse(post.segments_json) as Segment[], policy, { isMadeWithAi: post.is_made_with_ai === 1 });
  if (hasBlocking(lint)) throw new HttpError(422, "LINT_BLOCKING", "P0 lint findings must be fixed first", lint);

  const at = deps.now().toISOString();
  if (!(await deps.store.approve(id, sha, principal.email, at))) {
    throw new HttpError(409, "STALE_VIEW", "post changed concurrently; reload and review again");
  }
  const dismissedSiblings = await dismissCandidateSiblings(deps, post, principal.email, "approve", at);
  await deps.store.audit({
    brand_id: post.brand_id,
    post_id: id,
    actor: principal.email,
    action: "post.approved",
    content_sha256: sha,
    detail: post.candidate_group ? { candidate_group: post.candidate_group, dismissed_siblings: dismissedSiblings } : undefined,
    at,
  });
  return mustGet(deps.store, id);
}

export async function revokePost(deps: PostDeps, principal: Principal, id: string): Promise<PostRow> {
  if (principal.kind !== "human") throw new HttpError(403, "HUMAN_ONLY", "only a human approver can revoke");
  const post = await mustGet(deps.store, id);
  const at = deps.now().toISOString();
  if (!(await deps.store.revoke(id, at))) throw new HttpError(409, "NOT_REVOCABLE", `post is ${post.status}`);
  await deps.store.audit({ brand_id: post.brand_id, post_id: id, actor: principal.email, action: "post.revoked", content_sha256: post.content_sha256, at });
  return mustGet(deps.store, id);
}

export async function reopenPost(deps: PostDeps, principal: Principal, id: string): Promise<PostRow> {
  if (principal.kind !== "human") throw new HttpError(403, "HUMAN_ONLY", "only a human approver can reopen");
  const post = await mustGet(deps.store, id);
  if (post.status === "FAILED" && post.published_json !== "[]") {
    throw new HttpError(409, "PARTIALLY_PUBLISHED", "some segments are already live; resolve on Threads first");
  }
  const at = deps.now().toISOString();
  if (!(await deps.store.reopen(id, at))) throw new HttpError(409, "NOT_REOPENABLE", `post is ${post.status}`);
  await deps.store.audit({ brand_id: post.brand_id, post_id: id, actor: principal.email, action: "post.reopened", content_sha256: post.content_sha256, at });
  return mustGet(deps.store, id);
}

export interface PublishNowResult {
  outcome: PublishOutcome;
  post: PostRow;
}

/**
 * Human "publish now": skip the scheduled slot and release immediately through the SAME
 * pipeline the cron uses (`publishOne`: integrity, policy drift, daily cap, token, read-back).
 *  - APPROVED: `content_sha256` must equal the approved hash.
 *  - DRAFT   : zero P0 findings required; approval and publish are bound to the submitted hash
 *              (audited as `post.approved` + `post.publish_now`).
 * Anything else is a 409. Only the slot is moved; the atomic APPROVED -> PUBLISHING claim still
 * decides who publishes, so a cron run racing this request cannot double-publish.
 */
export async function publishNowPost(deps: PostDeps, publisher: PublisherDeps, principal: Principal, id: string, body: unknown): Promise<PublishNowResult> {
  if (principal.kind !== "human") throw new HttpError(403, "HUMAN_ONLY", "only a human approver can publish now");
  const sha = (body as { content_sha256?: unknown } | null)?.content_sha256;
  if (typeof sha !== "string" || !SHA_RE.test(sha)) throw new HttpError(400, "BAD_HASH", "content_sha256 required");

  const post = await mustGet(deps.store, id);
  if (post.status !== "DRAFT" && post.status !== "APPROVED") {
    throw new HttpError(409, "NOT_PUBLISHABLE", `post is ${post.status}; only DRAFT or APPROVED posts can be published now`);
  }
  if (post.content_sha256 !== sha || (post.status === "APPROVED" && post.approved_sha256 !== sha)) {
    throw new HttpError(409, "STALE_VIEW", "content changed since you loaded it; reload and review again");
  }

  const brand = await deps.store.getBrand(post.brand_id);
  if (!brand) throw new HttpError(404, "BRAND_NOT_FOUND", `brand ${post.brand_id} not registered`);
  if (brand.policy_acked_at === null) throw new HttpError(409, "POLICY_UNACKED", "acknowledge the brand policy before publishing");
  if (post.status === "DRAFT") {
    const policy = parseBrandPolicy(JSON.parse(brand.policy_json));
    const lint = lintSegments(JSON.parse(post.segments_json) as Segment[], policy, { isMadeWithAi: post.is_made_with_ai === 1 });
    if (hasBlocking(lint)) throw new HttpError(422, "LINT_BLOCKING", "P0 lint findings must be fixed first", lint);
  }

  // Pre-flight without side effects: refuse early rather than burn the approval on a gate that is
  // already known to fail. The publisher re-checks both authoritatively after claiming.
  if (!brand.threads_user_id || !brand.token_ciphertext) throw new HttpError(409, "NOT_CONNECTED", "brand is not connected to Threads");
  const cap = await dailyCapStatus(deps.store, brand, deps.now());
  if (cap.reached) throw new HttpError(409, "DAILY_CAP", `brand already at ${cap.cap} posts for ${cap.localDay}`);

  const at = deps.now().toISOString();
  const viaDraft = post.status === "DRAFT";
  if (!(await deps.store.expedite(id, sha, viaDraft ? principal.email : null, at))) {
    throw new HttpError(409, "STALE_VIEW", "post changed concurrently; reload and review again");
  }
  const dismissedSiblings = await dismissCandidateSiblings(deps, post, principal.email, "publish_now", at);
  if (viaDraft) {
    await deps.store.audit({
      brand_id: post.brand_id,
      post_id: id,
      actor: principal.email,
      action: "post.approved",
      content_sha256: sha,
      detail: { via: "publish_now", ...(post.candidate_group ? { candidate_group: post.candidate_group, dismissed_siblings: dismissedSiblings } : {}) },
      at,
    });
  }
  await deps.store.audit({
    brand_id: post.brand_id,
    post_id: id,
    actor: principal.email,
    action: "post.publish_now",
    content_sha256: sha,
    detail: { from_status: post.status, schedule_from: post.scheduled_at, schedule_to: at, ...(dismissedSiblings > 0 ? { dismissed_siblings: dismissedSiblings } : {}) },
    at,
  });

  const outcome = await publishOne(publisher, await mustGet(deps.store, id));
  return { outcome, post: await mustGet(deps.store, id) };
}

/** Public JSON shape (parsed fields; never includes tokens). */
export function presentPost(p: PostRow) {
  return {
    id: p.id,
    brand_id: p.brand_id,
    batch_id: p.batch_id,
    candidate_group: p.candidate_group ?? null,
    reviewer_note: p.reviewer_note ?? null,
    scheduled_at: p.scheduled_at,
    status: p.status,
    segments: JSON.parse(p.segments_json) as Segment[],
    is_made_with_ai: p.is_made_with_ai === 1,
    topic_tag: p.topic_tag,
    content_sha256: p.content_sha256,
    approved_sha256: p.approved_sha256,
    approved_by: p.approved_by,
    approved_at: p.approved_at,
    lint: JSON.parse(p.lint_json) as LintFinding[],
    policy_sha256: p.policy_sha256,
    attempt_count: p.attempt_count,
    last_error: p.last_error,
    published: JSON.parse(p.published_json) as unknown[],
    insights: parseStoredInsights(p.insights_json),
    updated_at: p.updated_at,
  };
}
