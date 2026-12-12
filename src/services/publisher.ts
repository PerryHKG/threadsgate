/**
 * Scheduled publisher — the "release" leg of maker-checker.
 *
 * Gates, in order (any failure is fail-closed):
 *   1. Integrity  : recomputed canonical hash must equal the approved hash.
 *   2. Policy     : re-lint against the brand's *current* policy (drift guard).
 *   3. Staleness  : never publish far outside the approved slot.
 *   4. Daily cap  : brand max_posts_per_day in the brand's local day.
 *   5. Token      : brand must be connected.
 * Then segments are published as a reply chain (1F, 2F as reply to 1F, ...),
 * progress is persisted after every segment so a retry resumes instead of
 * double-posting, and each published segment is read back and compared
 * byte-for-byte with what was approved.
 */
import { canonicalPostHash, sha256Hex, type MediaRef, type Segment } from "../core/hash";
import { hasBlocking, lintSegments } from "../core/lint";
import { parseBrandPolicy } from "../core/policy";
import { slotToUtcIso, utcToLocal } from "../core/schedule";
import { ThreadsApiError, type ThreadsClient } from "../threads/client";
import type { BrandRow, PostRow, PublishedSegment, Store } from "../store";

export type ThreadsPort = Pick<ThreadsClient, "createContainer" | "containerStatus" | "publish" | "getMedia">;

export interface PublisherDeps {
  store: Store;
  threads: ThreadsPort;
  decryptToken(brand: BrandRow): Promise<string>;
  mediaUrl(m: MediaRef): string;
  now(): Date;
  sleep(ms: number): Promise<void>;
  maxAttempts?: number;
  /** Refuse to publish if the slot was missed by more than this. Default 2h. */
  maxLatenessMs?: number;
  pollIntervalMs?: number;
  pollTimeoutMs?: number;
  /** PUBLISHING rows older than this are treated as crashed. Default 30 min. */
  stuckAfterMs?: number;
}

export interface PublishOutcome {
  post_id: string;
  result: "PUBLISHED" | "RECONCILE_MISMATCH" | "FAILED" | "RETRY" | "SKIPPED";
  reason?: string;
}

const ACTOR = "system:publisher";

class FatalPublishError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

class RetryablePublishError extends Error {}

export async function publishDue(deps: PublisherDeps, limit = 5): Promise<PublishOutcome[]> {
  const now = deps.now();
  await recoverStuck(deps, now);
  const due = await deps.store.listDue(now.toISOString(), limit);
  const outcomes: PublishOutcome[] = [];
  for (const post of due) {
    outcomes.push(await publishOne(deps, post));
  }
  return outcomes;
}

/**
 * A row stuck in PUBLISHING means a worker died mid-run. We cannot know whether
 * the last publish call landed, so we do NOT auto-retry (double-post risk):
 * the row goes to FAILED and a human decides (reopen → re-approve).
 */
async function recoverStuck(deps: PublisherDeps, now: Date): Promise<void> {
  const cutoff = new Date(now.getTime() - (deps.stuckAfterMs ?? 30 * 60_000)).toISOString();
  for (const p of await deps.store.listStuckPublishing(cutoff)) {
    const at = now.toISOString();
    await deps.store.finish(p.id, "FAILED", "STUCK_PUBLISHING: run interrupted; verify on Threads before reopening", at);
    await deps.store.audit({ brand_id: p.brand_id, post_id: p.id, actor: ACTOR, action: "publish.stuck", content_sha256: p.content_sha256, at });
  }
}

/** Daily cap in the brand's local day (shared by the publisher gate and the publish-now pre-flight). */
export async function dailyCapStatus(
  store: Store,
  brand: BrandRow,
  now: Date,
): Promise<{ reached: boolean; localDay: string; cap: number }> {
  const policy = parseBrandPolicy(JSON.parse(brand.policy_json));
  const localDay = utcToLocal(now.toISOString(), policy.timezone).date;
  const dayStart = slotToUtcIso(localDay, "00:00", policy.timezone);
  const reached = (await store.countPublishedSince(brand.id, dayStart)) >= policy.max_posts_per_day;
  return { reached, localDay, cap: policy.max_posts_per_day };
}

/**
 * Single-post release pipeline. Used by the cron (`publishDue`) and by the human
 * "publish now" action, so both paths run the exact same gates, claim and reconciliation.
 * The row must be APPROVED; the atomic `claim` (APPROVED -> PUBLISHING) guarantees that
 * concurrent callers cannot both publish it (the loser returns SKIPPED).
 */
export async function publishOne(deps: PublisherDeps, post: PostRow): Promise<PublishOutcome> {
  const { store } = deps;
  const ts = () => deps.now().toISOString();
  const audit = (action: string, detail?: Record<string, unknown>) =>
    store.audit({ brand_id: post.brand_id, post_id: post.id, actor: ACTOR, action, content_sha256: post.content_sha256, detail, at: ts() });
  const fail = async (code: string, message: string): Promise<PublishOutcome> => {
    await store.finish(post.id, "FAILED", `${code}: ${message}`, ts());
    await audit("publish.failed", { code, message });
    return { post_id: post.id, result: "FAILED", reason: code };
  };

  const brand = await store.getBrand(post.brand_id);
  if (!brand) return failUnclaimed(deps, post, "NO_BRAND", "brand row missing");

  // ---- Pre-claim gates (cheap, no side effects on Threads) ----
  const now = deps.now();
  const lateness = now.getTime() - new Date(post.scheduled_at).getTime();
  if (lateness > (deps.maxLatenessMs ?? 2 * 3600_000)) {
    return failUnclaimed(deps, post, "STALE_SLOT", `slot missed by ${Math.round(lateness / 60000)} min; reschedule and re-approve`);
  }

  const policy = parseBrandPolicy(JSON.parse(brand.policy_json));
  const cap = await dailyCapStatus(store, brand, now);
  if (cap.reached) {
    return failUnclaimed(deps, post, "DAILY_CAP", `brand already at ${cap.cap} posts for ${cap.localDay}`);
  }

  if (!(await store.claim(post.id, ts()))) {
    return { post_id: post.id, result: "SKIPPED", reason: "lost claim race" };
  }
  await audit("publish.claimed", { attempt: post.attempt_count + 1 });

  const segments = JSON.parse(post.segments_json) as Segment[];

  // ---- Gate 1: integrity ----
  const recomputed = await canonicalPostHash({
    brand_id: post.brand_id,
    segments,
    is_made_with_ai: post.is_made_with_ai === 1,
    topic_tag: post.topic_tag,
  });
  if (!post.approved_sha256 || recomputed !== post.approved_sha256 || recomputed !== post.content_sha256) {
    await audit("publish.integrity_violation", { recomputed, approved: post.approved_sha256 });
    return fail("INTEGRITY", "content hash differs from approved hash");
  }

  // ---- Gate 2: policy drift ----
  const findings = lintSegments(segments, policy, { isMadeWithAi: post.is_made_with_ai === 1 });
  if (hasBlocking(findings)) {
    return fail("POLICY_DRIFT", findings.filter((f) => f.severity === "P0").map((f) => f.code).join(","));
  }

  // ---- Gate 5: token ----
  if (!brand.threads_user_id || !brand.token_ciphertext) return fail("NO_TOKEN", "brand not connected to Threads");
  let token: string;
  try {
    token = await deps.decryptToken(brand);
  } catch {
    return fail("TOKEN_DECRYPT", "stored token could not be decrypted");
  }

  // ---- Publish chain (resumable) ----
  const progress = JSON.parse(post.published_json) as PublishedSegment[];
  try {
    for (let i = progress.length; i < segments.length; i++) {
      const seg = segments[i] as Segment;
      const replyTo = i === 0 ? undefined : progress[i - 1]?.media_id;
      if (i > 0 && !replyTo) throw new FatalPublishError("CHAIN_BROKEN", `missing parent for segment ${i}`);

      const creationId = await createSegmentContainer(deps, brand.threads_user_id, token, seg, {
        replyTo,
        topicTag: i === 0 ? post.topic_tag : null,
        isMadeWithAi: post.is_made_with_ai === 1,
      });
      const mediaId = await deps.threads.publish(brand.threads_user_id, token, creationId);

      // Persist BEFORE read-back so a read-back failure can never cause a re-post.
      const entry: PublishedSegment = { segment: i, media_id: mediaId, permalink: null, readback_sha256: "", match: false };
      progress.push(entry);
      await store.saveProgress(post.id, JSON.stringify(progress), ts());

      const back = await deps.threads.getMedia(mediaId, token).catch(() => null);
      const backText = back?.text ?? "";
      entry.permalink = back?.permalink ?? null;
      entry.readback_sha256 = await sha256Hex(backText);
      entry.match = back !== null && backText === seg.text;
      await store.saveProgress(post.id, JSON.stringify(progress), ts());
      await audit("publish.segment", { segment: i, media_id: mediaId, match: entry.match });
    }
  } catch (err) {
    return handlePublishError(deps, post, err, fail, audit);
  }

  const allMatch = progress.every((p) => p.match);
  const status = allMatch ? "PUBLISHED" : "RECONCILE_MISMATCH";
  await store.finish(post.id, status, allMatch ? null : "read-back text differs from approved text", ts());
  await audit(allMatch ? "publish.done" : "publish.reconcile_mismatch", {
    media_ids: progress.map((p) => p.media_id),
  });
  return { post_id: post.id, result: status };
}

async function createSegmentContainer(
  deps: PublisherDeps,
  userId: string,
  token: string,
  seg: Segment,
  o: { replyTo?: string; topicTag: string | null; isMadeWithAi: boolean },
): Promise<string> {
  const common = {
    reply_to_id: o.replyTo,
    topic_tag: o.topicTag ?? undefined,
    is_made_with_ai: o.isMadeWithAi,
  };
  let id: string;
  if (seg.media.length === 0) {
    id = await deps.threads.createContainer(userId, token, { media_type: "TEXT", text: seg.text, ...common });
  } else if (seg.media.length === 1) {
    const m = seg.media[0] as MediaRef;
    id = await deps.threads.createContainer(userId, token, {
      media_type: "IMAGE",
      image_url: deps.mediaUrl(m),
      alt_text: m.alt_text,
      text: seg.text || undefined,
      ...common,
    });
  } else {
    const children: string[] = [];
    for (const m of seg.media) {
      const child = await deps.threads.createContainer(userId, token, {
        media_type: "IMAGE",
        image_url: deps.mediaUrl(m),
        alt_text: m.alt_text,
        is_carousel_item: true,
      });
      await waitFinished(deps, child, token);
      children.push(child);
    }
    id = await deps.threads.createContainer(userId, token, {
      media_type: "CAROUSEL",
      children,
      text: seg.text || undefined,
      ...common,
    });
  }
  await waitFinished(deps, id, token);
  return id;
}

async function waitFinished(deps: PublisherDeps, containerId: string, token: string): Promise<void> {
  const interval = deps.pollIntervalMs ?? 3000;
  const deadline = deps.now().getTime() + (deps.pollTimeoutMs ?? 60_000);
  for (;;) {
    const s = await deps.threads.containerStatus(containerId, token);
    if (s.status === "FINISHED") return;
    if (s.status === "ERROR" || s.status === "EXPIRED" || s.status === "PUBLISHED") {
      throw new FatalPublishError("CONTAINER_" + s.status, s.error_message ?? `container ${containerId} is ${s.status}`);
    }
    if (deps.now().getTime() >= deadline) throw new RetryablePublishError(`container ${containerId} not ready in time`);
    await deps.sleep(interval);
  }
}

async function handlePublishError(
  deps: PublisherDeps,
  post: PostRow,
  err: unknown,
  fail: (code: string, message: string) => Promise<PublishOutcome>,
  audit: (action: string, detail?: Record<string, unknown>) => Promise<void>,
): Promise<PublishOutcome> {
  const attempts = post.attempt_count + 1;
  const max = deps.maxAttempts ?? 3;
  const message = err instanceof Error ? err.message : String(err);
  const retryable = err instanceof RetryablePublishError || (err instanceof ThreadsApiError && err.retryable);

  if (err instanceof FatalPublishError) return fail(err.code, message);
  if (retryable && attempts < max) {
    await deps.store.releaseForRetry(post.id, message, deps.now().toISOString());
    await audit("publish.retry_scheduled", { attempt: attempts, message });
    return { post_id: post.id, result: "RETRY", reason: message };
  }
  return fail(retryable ? "RETRIES_EXHAUSTED" : "API_ERROR", message);
}

/** Fail a post that was never claimed (pre-claim gate). APPROVED -> FAILED via claim-then-finish to stay race-safe. */
async function failUnclaimed(deps: PublisherDeps, post: PostRow, code: string, message: string): Promise<PublishOutcome> {
  const at = deps.now().toISOString();
  if (!(await deps.store.claim(post.id, at))) return { post_id: post.id, result: "SKIPPED", reason: "lost claim race" };
  await deps.store.finish(post.id, "FAILED", `${code}: ${message}`, at);
  await deps.store.audit({
    brand_id: post.brand_id,
    post_id: post.id,
    actor: ACTOR,
    action: "publish.blocked",
    content_sha256: post.content_sha256,
    detail: { code, message },
    at,
  });
  return { post_id: post.id, result: "FAILED", reason: code };
}
