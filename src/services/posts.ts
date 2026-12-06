/**
 * Post lifecycle use-cases (transport-agnostic, unit-testable):
 *   agent  : ingestBatch, editPost (DRAFT only)
 *   human  : editPost (any pre-publish state; voids approval), approvePost, revokePost, reopenPost
 * Separation of duties is enforced here, not in the UI.
 */
import { canonicalPostHash, sha256Hex, type MediaRef, type Segment } from "../core/hash";
import { hasBlocking, lintSegments, type LintFinding } from "../core/lint";
import { parseBrandPolicy, policyHash, type BrandPolicy } from "../core/policy";
import { isOnSlot, slotToUtcIso } from "../core/schedule";
import { normalizeNewlines } from "../core/text";
import type { Principal } from "../lib/auth";
import type { PostRow, Store } from "../store";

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

function resolveSchedule(input: Record<string, unknown>, policy: BrandPolicy, now: Date): string {
  let iso: string;
  if (typeof input.local_date === "string" && typeof input.slot === "string") {
    if (!policy.slots.includes(input.slot)) {
      throw new HttpError(422, "SLOT_NOT_ALLOWED", `slot ${input.slot} is not one of ${policy.slots.join(", ")}`);
    }
    iso = slotToUtcIso(input.local_date, input.slot, policy.timezone);
  } else if (typeof input.scheduled_at === "string" && !Number.isNaN(Date.parse(input.scheduled_at))) {
    iso = new Date(input.scheduled_at).toISOString();
    if (!isOnSlot(iso, policy.slots, policy.timezone)) {
      throw new HttpError(422, "SLOT_NOT_ALLOWED", `scheduled_at does not land on a brand slot (${policy.timezone})`);
    }
  } else {
    throw new HttpError(400, "BAD_SCHEDULE", "provide local_date + slot, or scheduled_at (ISO-8601)");
  }
  if (Date.parse(iso) <= now.getTime()) throw new HttpError(422, "SCHEDULE_IN_PAST", `schedule ${iso} is in the past`);
  return iso;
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

/** Register or update a brand's policy snapshot. Changes are audited so reviewers can see drift. */
export async function upsertPolicy(deps: PostDeps, principal: Principal, raw: unknown): Promise<{ brand_id: string; policy_sha256: string; changed: boolean }> {
  let policy: BrandPolicy;
  try {
    policy = parseBrandPolicy(raw);
  } catch (e) {
    throw new HttpError(400, "BAD_POLICY", e instanceof Error ? e.message : "invalid policy");
  }
  const sha = await policyHash(policy);
  const existing = await deps.store.getBrand(policy.brand_id);
  const changed = existing?.policy_sha256 !== sha;
  if (changed) {
    const at = deps.now().toISOString();
    await deps.store.upsertBrandPolicy(
      { id: policy.brand_id, display_name: policy.display_name, timezone: policy.timezone, policy_json: JSON.stringify(policy), policy_sha256: sha },
      at,
    );
    await deps.store.audit({
      brand_id: policy.brand_id,
      post_id: null,
      actor: actorOf(principal),
      action: existing ? "brand.policy_changed" : "brand.registered",
      detail: { from: existing?.policy_sha256 ?? null, to: sha },
      at,
    });
  }
  return { brand_id: policy.brand_id, policy_sha256: sha, changed };
}

export interface IngestResult {
  client_ref: string;
  post_id: string;
  status: "created" | "exists";
  scheduled_at: string;
  content_sha256: string;
  lint: LintFinding[];
}

/** Agent pushes a weekly batch. Idempotent per (brand, batch_id, client_ref). */
export async function ingestBatch(deps: PostDeps, principal: Principal, body: unknown): Promise<IngestResult[]> {
  if (principal.kind !== "agent") throw new HttpError(403, "AGENT_ONLY", "batches are submitted by the maker agent");
  const b = (body ?? {}) as Record<string, unknown>;
  if (typeof b.batch_id !== "string" || !/^[\w.-]{1,64}$/.test(b.batch_id)) {
    throw new HttpError(400, "BAD_BATCH_ID", "batch_id: 1–64 chars [A-Za-z0-9_.-]");
  }
  if (!Array.isArray(b.posts) || b.posts.length === 0 || b.posts.length > 100) {
    throw new HttpError(400, "BAD_POSTS", "posts must be an array of 1..100");
  }
  const { brand_id } = await upsertPolicy(deps, principal, b.policy);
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
    const scheduledAt = resolveSchedule(p, policy, now);
    const lint = lintSegments(segments, policy, { isMadeWithAi: isAi });
    const sha = await canonicalPostHash({ brand_id, segments, is_made_with_ai: isAi, topic_tag: topic });
    const at = now.toISOString();

    const row: PostRow = {
      id,
      brand_id,
      batch_id: b.batch_id,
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
    await deps.store.audit({ brand_id, post_id: id, actor: "agent", action: "post.created", content_sha256: sha, detail: { batch_id: b.batch_id, client_ref: clientRef }, at });
    results.push({ client_ref: clientRef, post_id: id, status: "created", scheduled_at: scheduledAt, content_sha256: sha, lint });
  }
  return results;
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
  const scheduledAt = b.local_date !== undefined || b.scheduled_at !== undefined ? resolveSchedule(b, policy, now) : post.scheduled_at;

  const lint = lintSegments(segments, policy, { isMadeWithAi: isAi });
  const sha = await canonicalPostHash({ brand_id: post.brand_id, segments, is_made_with_ai: isAi, topic_tag: topic });
  const at = now.toISOString();
  const ok = await deps.store.updateContent(id, {
    segments_json: JSON.stringify(segments),
    content_sha256: sha,
    lint_json: JSON.stringify(lint),
    is_made_with_ai: isAi ? 1 : 0,
    topic_tag: topic,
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

/** "Approve what you saw": the reviewer submits the hash their screen rendered. */
export async function approvePost(deps: PostDeps, principal: Principal, id: string, body: unknown): Promise<PostRow> {
  if (principal.kind !== "human") throw new HttpError(403, "HUMAN_ONLY", "only a human approver can approve");
  const sha = (body as { content_sha256?: unknown } | null)?.content_sha256;
  if (typeof sha !== "string" || !SHA_RE.test(sha)) throw new HttpError(400, "BAD_HASH", "content_sha256 required");

  const post = await mustGet(deps.store, id);
  if (post.status !== "DRAFT") throw new HttpError(409, "NOT_DRAFT", `post is ${post.status}`);
  if (post.content_sha256 !== sha) throw new HttpError(409, "STALE_VIEW", "content changed since you loaded it; reload and review again");
  if (Date.parse(post.scheduled_at) <= deps.now().getTime()) throw new HttpError(422, "SCHEDULE_IN_PAST", "reschedule before approving");

  const { policy } = await brandPolicy(deps.store, post.brand_id);
  const lint = lintSegments(JSON.parse(post.segments_json) as Segment[], policy, { isMadeWithAi: post.is_made_with_ai === 1 });
  if (hasBlocking(lint)) throw new HttpError(422, "LINT_BLOCKING", "P0 lint findings must be fixed first", lint);

  const at = deps.now().toISOString();
  if (!(await deps.store.approve(id, sha, principal.email, at))) {
    throw new HttpError(409, "STALE_VIEW", "post changed concurrently; reload and review again");
  }
  await deps.store.audit({ brand_id: post.brand_id, post_id: id, actor: principal.email, action: "post.approved", content_sha256: sha, at });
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

/** Public JSON shape (parsed fields; never includes tokens). */
export function presentPost(p: PostRow) {
  return {
    id: p.id,
    brand_id: p.brand_id,
    batch_id: p.batch_id,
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
    updated_at: p.updated_at,
  };
}
