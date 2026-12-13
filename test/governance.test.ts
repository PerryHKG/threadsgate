import { beforeEach, describe, expect, it } from "vitest";
import { encryptSecret } from "../src/lib/crypto";
import type { Principal } from "../src/lib/auth";
import { ackPolicy, approvePost, editPost, HttpError, ingestBatch, presentPost, publishNowPost, rejectPolicy, reopenPost, revokePost, upsertPolicy, type PostDeps } from "../src/services/posts";
import { publishDue, type PublisherDeps } from "../src/services/publisher";
import { buildInsightsSummary, syncBrandInsights, syncPostInsights, syncRecentInsights, type InsightsDeps } from "../src/services/insights";
import {
  cancelRadarDraftRequest,
  createRadarDraftRequest,
  fulfillRadarDraftRequest,
  listBrandRadarDraftRequests,
  listBrandRadarRuns,
  recordRadarRun,
} from "../src/services/radar";
import {
  configureBrandWebAnalytics,
  getBrandWebAnalytics,
  normalizeWebAnalyticsPayload,
  pullBrandWebAnalytics,
  pushWebAnalyticsSnapshot,
  validateAnalyticsUrl,
} from "../src/services/web-analytics";
import { parseMediaInsightsResponse, ThreadsApiError, ThreadsClient } from "../src/threads/client";
import { tokenDecryptor } from "../src/services/accounts";
import { ACME_POLICY, FakeThreads } from "./fixtures";
import { MemoryStore } from "./memory-store";

const AGENT: Principal = { kind: "agent" };
const HUMAN: Principal = { kind: "human", email: "approver@example.com" };
const KEY = btoa(String.fromCharCode(...new Uint8Array(32).fill(7)));

// Saturday 2026-12-05 22:00 HKT
let clock = new Date("2026-12-05T14:00:00.000Z");
const now = () => new Date(clock);

const ONE_F = "財務團隊留意：\n\n今個月有三項跨境結算設定要核對。\n\n第一，查清楚週末匯差。";
const TWO_F = "詳細清單 👉 https://acme.example.com/fx-audit";

function postDeps(store: MemoryStore): PostDeps {
  return { store, now, mediaExists: async () => true };
}

async function expectHttp(p: Promise<unknown>, status: number, code: string) {
  const err = await p.then(
    () => null,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(HttpError);
  expect((err as HttpError).status).toBe(status);
  expect((err as HttpError).code).toBe(code);
}

async function seed(store: MemoryStore, segments = [ONE_F, TWO_F], slot = "08:30", date = "2026-12-07", ack = true) {
  const { policy, results } = await ingestBatch(postDeps(store), AGENT, {
    batch_id: "2026-W50",
    policy: ACME_POLICY,
    posts: [{ client_ref: `${date}-${slot}`, local_date: date, slot, segments: segments.map((text) => ({ text })) }],
  });
  if (ack && !policy.acked) await ackPolicy(postDeps(store), HUMAN, policy.brand_id, { policy_sha256: policy.active_sha256 });
  return results[0]!;
}

async function connect(store: MemoryStore) {
  const enc = await encryptSecret("long-lived-token", KEY);
  await store.setBrandToken(
    "acme",
    { token_ciphertext: enc.ciphertext, token_iv: enc.iv, token_expires_at: "2027-02-01T00:00:00.000Z", token_refreshed_at: clock.toISOString(), threads_user_id: "1789", threads_username: "acmepay" },
    clock.toISOString(),
  );
}

describe("maker-checker: ingest, edit, approve", () => {
  let store: MemoryStore;
  beforeEach(() => {
    clock = new Date("2026-12-05T14:00:00.000Z");
    store = new MemoryStore();
  });

  it("ingests as DRAFT, converts HKT slot to UTC, and is idempotent per batch/client_ref", async () => {
    const r = await seed(store);
    expect(r.status).toBe("created");
    expect(r.scheduled_at).toBe("2026-12-07T00:30:00.000Z");
    expect(r.lint).toEqual([]);
    expect((await store.getPost(r.post_id))?.status).toBe("DRAFT");
    const again = await seed(store);
    expect(again).toMatchObject({ status: "exists", post_id: r.post_id });
    expect(store.posts.size).toBe(1);
  });

  it("rejects slots outside the brand policy and past schedules", async () => {
    await expectHttp(seed(store, [ONE_F], "10:00"), 422, "SLOT_NOT_ALLOWED");
    await expectHttp(seed(store, [ONE_F], "08:30", "2026-12-01"), 422, "SCHEDULE_IN_PAST");
  });

  it("only the agent may submit batches", async () => {
    await expectHttp(ingestBatch(postDeps(store), HUMAN, { batch_id: "x", policy: ACME_POLICY, posts: [{}] }), 403, "AGENT_ONLY");
  });

  it("agent can never approve", async () => {
    const r = await seed(store);
    await expectHttp(approvePost(postDeps(store), AGENT, r.post_id, { content_sha256: r.content_sha256 }), 403, "HUMAN_ONLY");
  });

  it("approve-what-you-saw: a stale hash is refused", async () => {
    const r = await seed(store);
    await editPost(postDeps(store), AGENT, r.post_id, { segments: [{ text: ONE_F + "\n\n加一句" }, { text: TWO_F }] });
    await expectHttp(approvePost(postDeps(store), HUMAN, r.post_id, { content_sha256: r.content_sha256 }), 409, "STALE_VIEW");
  });

  it("human approval locks the exact hash; any later edit voids it", async () => {
    const r = await seed(store);
    const approved = await approvePost(postDeps(store), HUMAN, r.post_id, { content_sha256: r.content_sha256 });
    expect(approved).toMatchObject({ status: "APPROVED", approved_sha256: r.content_sha256, approved_by: HUMAN.kind === "human" ? HUMAN.email : "" });

    await expectHttp(editPost(postDeps(store), AGENT, r.post_id, { segments: [{ text: "sneaky" }] }), 409, "NOT_EDITABLE");

    const edited = await editPost(postDeps(store), HUMAN, r.post_id, { segments: [{ text: ONE_F.replace("\n\n", "\n") }, { text: TWO_F }] });
    expect(edited.status).toBe("DRAFT");
    expect(edited.approved_sha256).toBeNull();
    expect(store.auditLog.map((a) => a.action)).toContain("post.edited_approval_voided");
  });

  it("P0 lint blocks approval (unfilled placeholder)", async () => {
    const r = await seed(store, [ONE_F, "連結：[待填入自有品牌網域，如 acme.example.com]"]);
    expect(r.lint.map((f) => f.code)).toContain("UNFILLED_PLACEHOLDER");
    await expectHttp(approvePost(postDeps(store), HUMAN, r.post_id, { content_sha256: r.content_sha256 }), 422, "LINT_BLOCKING");
  });

  it("revoke and reopen require a fresh approval", async () => {
    const r = await seed(store);
    await approvePost(postDeps(store), HUMAN, r.post_id, { content_sha256: r.content_sha256 });
    expect((await revokePost(postDeps(store), HUMAN, r.post_id)).status).toBe("REVOKED");
    expect((await reopenPost(postDeps(store), HUMAN, r.post_id)).status).toBe("DRAFT");
    await expectHttp(revokePost(postDeps(store), AGENT, r.post_id), 403, "HUMAN_ONLY");
  });

  it("lets human approver reschedule to any custom HH:MM slot (e.g. London/NYC hours) while restricting agent to policy slots", async () => {
    const r = await seed(store, [ONE_F, TWO_F], "19:30", "2026-12-11");
    // Agent cannot move draft off brand policy slots
    await expectHttp(editPost(postDeps(store), AGENT, r.post_id, { local_date: "2026-12-11", slot: "20:30" }), 422, "SLOT_NOT_ALLOWED");

    // Human approves, then reschedules to 20:30 HKT (12:30 GMT London lunch): voids approval cleanly & logs schedule shift
    await approvePost(postDeps(store), HUMAN, r.post_id, { content_sha256: r.content_sha256 });
    const moved = await editPost(postDeps(store), HUMAN, r.post_id, { local_date: "2026-12-11", slot: "20:30" });
    expect(moved.status).toBe("DRAFT");
    expect(moved.approved_sha256).toBeNull();
    expect(moved.scheduled_at).toBe("2026-12-11T12:30:00.000Z");

    // Past or malformed schedule still rejected for human
    await expectHttp(editPost(postDeps(store), HUMAN, r.post_id, { local_date: "2026-12-01", slot: "20:30" }), 422, "SCHEDULE_IN_PAST");
    await expectHttp(editPost(postDeps(store), HUMAN, r.post_id, { local_date: "bad-date", slot: "25:99" }), 400, "BAD_SCHEDULE");
  });
});

describe("publisher", () => {
  let store: MemoryStore;
  let threads: FakeThreads;
  let deps: PublisherDeps;

  beforeEach(async () => {
    clock = new Date("2026-12-05T14:00:00.000Z");
    store = new MemoryStore();
    threads = new FakeThreads();
    deps = {
      store,
      threads,
      decryptToken: tokenDecryptor(KEY),
      mediaUrl: (m) => `https://tg.example/media/${m.sha256}.${m.ext}`,
      now,
      sleep: async (ms) => {
        clock = new Date(clock.getTime() + ms);
      },
    };
    store.forcePolicy(
      { id: "acme", display_name: "Acme", timezone: "Asia/Hong_Kong", policy_json: JSON.stringify(ACME_POLICY), policy_sha256: "x" },
      clock.toISOString(),
    );
    await connect(store);
  });

  async function approved(segments = [ONE_F, TWO_F], slot = "08:30") {
    const r = await seed(store, segments, slot);
    await approvePost({ store, now, mediaExists: async () => true }, HUMAN, r.post_id, { content_sha256: r.content_sha256 });
    return r.post_id;
  }
  const atSlot = (iso = "2026-12-07T00:30:00.000Z", plusMs = 60_000) => {
    clock = new Date(Date.parse(iso) + plusMs);
  };

  it("does nothing before the slot", async () => {
    await approved();
    expect(await publishDue(deps)).toEqual([]);
  });

  it("publishes 1F then 2F as a reply chain and reconciles exact text", async () => {
    const id = await approved();
    atSlot();
    const [o] = await publishDue(deps);
    expect(o).toMatchObject({ post_id: id, result: "PUBLISHED" });
    const creates = threads.creates();
    expect(creates[0]).toMatchObject({ media_type: "TEXT", text: ONE_F, reply_to_id: undefined });
    expect(creates[1]).toMatchObject({ media_type: "TEXT", text: TWO_F });
    const published = JSON.parse((await store.getPost(id))!.published_json);
    expect(creates[1]!.reply_to_id).toBe(published[0].media_id);
    expect(published.every((p: { match: boolean }) => p.match)).toBe(true);
  });

  it("never publishes DRAFT content", async () => {
    await seed(store);
    atSlot();
    expect(await publishDue(deps)).toEqual([]);
    expect(threads.calls).toHaveLength(0);
  });

  it("integrity gate: tampered content after approval is not published", async () => {
    const id = await approved();
    store.posts.get(id)!.segments_json = JSON.stringify([{ text: "tampered", media: [] }]);
    atSlot();
    const [o] = await publishDue(deps);
    expect(o).toMatchObject({ result: "FAILED", reason: "INTEGRITY" });
    expect(threads.calls).toHaveLength(0);
    expect(store.auditLog.map((a) => a.action)).toContain("publish.integrity_violation");
  });

  it("flags RECONCILE_MISMATCH when Threads renders different text", async () => {
    const id = await approved();
    threads.readbackTransform = (t) => t.replace(/\n\n/g, "\n");
    atSlot();
    const [o] = await publishDue(deps);
    expect(o).toMatchObject({ post_id: id, result: "RECONCILE_MISMATCH" });
  });

  it("retries transient errors and resumes without re-posting 1F", async () => {
    const id = await approved();
    threads.failPublishAt = { call: 2, status: 503 }; // 2F publish fails once
    atSlot();
    expect((await publishDue(deps))[0]).toMatchObject({ result: "RETRY" });
    expect((await store.getPost(id))!.status).toBe("APPROVED");

    threads.failPublishAt = null;
    expect((await publishDue(deps))[0]).toMatchObject({ result: "PUBLISHED" });
    const rootCreates = threads.creates().filter((c) => c.text === ONE_F);
    expect(rootCreates).toHaveLength(1);
    expect(JSON.parse((await store.getPost(id))!.published_json)).toHaveLength(2);
  });

  it("fails fast on non-retryable API errors", async () => {
    await approved();
    threads.failPublishAt = { call: 1, status: 400 };
    atSlot();
    expect((await publishDue(deps))[0]).toMatchObject({ result: "FAILED", reason: "API_ERROR" });
  });

  it("gives up after max attempts", async () => {
    const id = await approved();
    atSlot();
    for (let i = 0; i < 3; i++) {
      threads.failPublishAt = { call: i + 1, status: 500 };
      await publishDue(deps);
    }
    const p = (await store.getPost(id))!;
    expect(p.status).toBe("FAILED");
    expect(p.last_error).toContain("RETRIES_EXHAUSTED");
  });

  it("refuses stale slots (worker was down)", async () => {
    await approved();
    atSlot(undefined, 3 * 3600_000);
    expect((await publishDue(deps))[0]).toMatchObject({ result: "FAILED", reason: "STALE_SLOT" });
    expect(threads.calls).toHaveLength(0);
  });

  it("enforces the brand daily cap", async () => {
    await approved([ONE_F], "08:30");
    await approved([ONE_F + "!"], "12:30");
    store.forcePolicy(
      { id: "acme", display_name: "Acme", timezone: "Asia/Hong_Kong", policy_json: JSON.stringify({ ...ACME_POLICY, max_posts_per_day: 1 }), policy_sha256: "y" },
      clock.toISOString(),
    );
    atSlot();
    expect((await publishDue(deps))[0]).toMatchObject({ result: "PUBLISHED" });
    atSlot("2026-12-07T04:30:00.000Z");
    expect((await publishDue(deps))[0]).toMatchObject({ result: "FAILED", reason: "DAILY_CAP" });
  });

  it("policy drift: re-lints against the current brand policy at publish time", async () => {
    await approved([ONE_F, TWO_F]);
    store.forcePolicy(
      { id: "acme", display_name: "Acme", timezone: "Asia/Hong_Kong", policy_json: JSON.stringify({ ...ACME_POLICY, banned_terms: ["匯差"] }), policy_sha256: "z" },
      clock.toISOString(),
    );
    atSlot();
    expect((await publishDue(deps))[0]).toMatchObject({ result: "FAILED", reason: "POLICY_DRIFT" });
  });

  it("waits for media containers and builds carousels", async () => {
    const sha = (c: string) => c.repeat(64);
    const { results: r } = await ingestBatch({ store, now, mediaExists: async () => true }, AGENT, {
      batch_id: "w",
      policy: ACME_POLICY,
      posts: [{ local_date: "2026-12-07", slot: "08:30", segments: [{ text: ONE_F, media: [{ sha256: sha("a"), ext: "png", alt_text: "chart" }, { sha256: sha("b"), ext: "jpg", alt_text: "table" }] }] }],
    });
    await approvePost({ store, now, mediaExists: async () => true }, HUMAN, r[0]!.post_id, { content_sha256: r[0]!.content_sha256 });
    threads.statusSeq = ["IN_PROGRESS", "FINISHED"];
    atSlot();
    expect((await publishDue(deps))[0]).toMatchObject({ result: "PUBLISHED" });
    const c = threads.creates();
    expect(c.slice(0, 2).every((x) => x.is_carousel_item === true && x.media_type === "IMAGE")).toBe(true);
    expect(c[0]!.image_url).toBe(`https://tg.example/media/${sha("a")}.png`);
    expect(c[2]).toMatchObject({ media_type: "CAROUSEL", text: ONE_F });
  });

  it("does not auto-retry rows stuck in PUBLISHING (double-post guard)", async () => {
    const id = await approved();
    atSlot();
    await store.claim(id, clock.toISOString());
    clock = new Date(clock.getTime() + 31 * 60_000);
    await publishDue(deps);
    const p = (await store.getPost(id))!;
    expect(p.status).toBe("FAILED");
    expect(p.last_error).toContain("STUCK_PUBLISHING");
    expect(threads.calls).toHaveLength(0);
  });
});

describe("publish now (human-only, same pipeline as the scheduler)", () => {
  let store: MemoryStore;
  let threads: FakeThreads;
  let deps: PublisherDeps;

  beforeEach(async () => {
    clock = new Date("2026-12-05T14:00:00.000Z");
    store = new MemoryStore();
    threads = new FakeThreads();
    deps = {
      store,
      threads,
      decryptToken: tokenDecryptor(KEY),
      mediaUrl: (m) => `https://tg.example/media/${m.sha256}.${m.ext}`,
      now,
      sleep: async (ms) => {
        clock = new Date(clock.getTime() + ms);
      },
    };
  });

  const pub = (principal: Principal, id: string, sha: unknown) => publishNowPost(postDeps(store), deps, principal, id, { content_sha256: sha });
  const actions = (id: string) => store.auditLog.filter((a) => a.post_id === id).map((a) => a.action);

  it("publishes an APPROVED post immediately and records the human actor", async () => {
    const r = await seed(store);
    await connect(store);
    await approvePost(postDeps(store), HUMAN, r.post_id, { content_sha256: r.content_sha256 });
    const { outcome, post } = await pub(HUMAN, r.post_id, r.content_sha256);
    expect(outcome).toMatchObject({ post_id: r.post_id, result: "PUBLISHED" });
    expect(post.status).toBe("PUBLISHED");
    expect(post.scheduled_at).toBe(clock.toISOString());
    expect(threads.creates().map((c) => c.text)).toEqual([ONE_F, TWO_F]);
    const evt = store.auditLog.find((a) => a.action === "post.publish_now")!;
    expect(evt).toMatchObject({ actor: "approver@example.com", content_sha256: r.content_sha256 });
    expect(evt.detail).toMatchObject({ from_status: "APPROVED", schedule_from: "2026-12-07T00:30:00.000Z" });
    expect(actions(r.post_id)).toEqual(expect.arrayContaining(["post.publish_now", "publish.claimed", "publish.done"]));
  });

  it("refuses a hash that differs from the approved hash", async () => {
    const r = await seed(store);
    await connect(store);
    await approvePost(postDeps(store), HUMAN, r.post_id, { content_sha256: r.content_sha256 });
    await expectHttp(pub(HUMAN, r.post_id, "0".repeat(64)), 409, "STALE_VIEW");
    await expectHttp(pub(HUMAN, r.post_id, "not-a-hash"), 400, "BAD_HASH");
    expect((await store.getPost(r.post_id))!.status).toBe("APPROVED");
    expect(threads.calls).toHaveLength(0);
  });

  it("agent credential can never publish now", async () => {
    const r = await seed(store);
    await connect(store);
    await approvePost(postDeps(store), HUMAN, r.post_id, { content_sha256: r.content_sha256 });
    await expectHttp(pub(AGENT, r.post_id, r.content_sha256), 403, "HUMAN_ONLY");
    expect(threads.calls).toHaveLength(0);
  });

  it("a DRAFT with P0 lint findings is refused and stays DRAFT", async () => {
    const r = await seed(store, [ONE_F, "連結：[待填入自有品牌網域，如 acme.example.com]"]);
    await connect(store);
    await expectHttp(pub(HUMAN, r.post_id, r.content_sha256), 422, "LINT_BLOCKING");
    expect((await store.getPost(r.post_id))!).toMatchObject({ status: "DRAFT", approved_sha256: null });
    expect(threads.calls).toHaveLength(0);
  });

  it("a clean DRAFT is approved and published atomically, bound to the submitted hash", async () => {
    const r = await seed(store);
    await connect(store);
    const { outcome, post } = await pub(HUMAN, r.post_id, r.content_sha256);
    expect(outcome.result).toBe("PUBLISHED");
    expect(post).toMatchObject({ status: "PUBLISHED", approved_sha256: r.content_sha256, approved_by: "approver@example.com" });
    const a = actions(r.post_id);
    expect(a.indexOf("post.approved")).toBeGreaterThan(-1);
    expect(a.indexOf("post.approved")).toBeLessThan(a.indexOf("post.publish_now"));
    expect(store.auditLog.find((x) => x.action === "post.approved" && x.post_id === r.post_id)!.detail).toMatchObject({ via: "publish_now" });
  });

  it("anything other than DRAFT/APPROVED is a 409 (already PUBLISHED, REVOKED)", async () => {
    const r = await seed(store);
    await connect(store);
    await pub(HUMAN, r.post_id, r.content_sha256);
    await expectHttp(pub(HUMAN, r.post_id, r.content_sha256), 409, "NOT_PUBLISHABLE");

    const r2 = await seed(store, [ONE_F], "12:30");
    await revokePost(postDeps(store), HUMAN, r2.post_id);
    await expectHttp(pub(HUMAN, r2.post_id, r2.content_sha256), 409, "NOT_PUBLISHABLE");
    expect(threads.creates()).toHaveLength(2);
  });

  it("refuses without side effects when the brand is not connected", async () => {
    const r = await seed(store);
    await expectHttp(pub(HUMAN, r.post_id, r.content_sha256), 409, "NOT_CONNECTED");
    expect((await store.getPost(r.post_id))!).toMatchObject({ status: "DRAFT", scheduled_at: "2026-12-07T00:30:00.000Z" });
  });

  it("the scheduler never re-publishes a post released via publish now", async () => {
    const r = await seed(store);
    await connect(store);
    await approvePost(postDeps(store), HUMAN, r.post_id, { content_sha256: r.content_sha256 });
    await pub(HUMAN, r.post_id, r.content_sha256);
    const callsAfter = threads.calls.length;
    clock = new Date("2026-12-07T00:31:00.000Z"); // original slot passes
    expect(await publishDue(deps)).toEqual([]);
    clock = new Date(clock.getTime() + 60 * 60_000);
    expect(await publishDue(deps)).toEqual([]);
    expect(threads.calls).toHaveLength(callsAfter);
    expect(threads.creates().filter((c) => c.text === ONE_F)).toHaveLength(1);
  });

  it("if the scheduler claimed the row first, publish now reports SKIPPED and does not post again", async () => {
    const r = await seed(store);
    await connect(store);
    await approvePost(postDeps(store), HUMAN, r.post_id, { content_sha256: r.content_sha256 });
    // Simulate the cron winning the APPROVED -> PUBLISHING claim between expedite and claim.
    const realExpedite = store.expedite.bind(store);
    store.expedite = async (...args) => {
      const ok = await realExpedite(...args);
      await store.claim(r.post_id, clock.toISOString());
      return ok;
    };
    const { outcome, post } = await pub(HUMAN, r.post_id, r.content_sha256);
    expect(outcome).toMatchObject({ result: "SKIPPED" });
    expect(post.status).toBe("PUBLISHING");
    expect(threads.calls).toHaveLength(0);
  });
});

describe("policy changes need human acknowledgement (maker cannot edit the checker's rulebook)", () => {
  let store: MemoryStore;
  beforeEach(() => {
    clock = new Date("2026-12-05T14:00:00.000Z");
    store = new MemoryStore();
  });

  it("a new brand's policy blocks approvals until a human acknowledges it", async () => {
    const r = await seed(store, undefined, undefined, undefined, false);
    await expectHttp(approvePost(postDeps(store), HUMAN, r.post_id, { content_sha256: r.content_sha256 }), 409, "POLICY_UNACKED");
    const b = (await store.getBrand("acme"))!;
    await expectHttp(ackPolicy(postDeps(store), AGENT, "acme", { policy_sha256: b.policy_sha256 }), 403, "HUMAN_ONLY");
    await expectHttp(ackPolicy(postDeps(store), HUMAN, "acme", { policy_sha256: "0".repeat(64) }), 409, "STALE_VIEW");
    const st = await ackPolicy(postDeps(store), HUMAN, "acme", { policy_sha256: b.policy_sha256 });
    expect(st).toMatchObject({ acked: true, pending_sha256: null });
    expect((await approvePost(postDeps(store), HUMAN, r.post_id, { content_sha256: r.content_sha256 })).status).toBe("APPROVED");
  });

  it("an agent-side policy change stays pending; lint keeps using the active policy", async () => {
    await seed(store);
    const before = (await store.getBrand("acme"))!;
    const loosened = { ...ACME_POLICY, banned_terms: [] as string[], max_posts_per_day: 20 };
    const st = await upsertPolicy(postDeps(store), AGENT, loosened);
    expect(st.active_sha256).toBe(before.policy_sha256);
    expect(st.pending_sha256).not.toBeNull();
    expect(st.acked).toBe(true);
    expect(JSON.parse((await store.getBrand("acme"))!.policy_json).max_posts_per_day).toBe(ACME_POLICY.max_posts_per_day);
    expect(store.auditLog.map((a) => a.action)).toContain("brand.policy_proposed");
    // Re-proposing the same change is a no-op (no audit spam)
    await upsertPolicy(postDeps(store), AGENT, loosened);
    expect(store.auditLog.filter((a) => a.action === "brand.policy_proposed")).toHaveLength(1);
  });

  it("promotion is hash-bound and re-lints open posts; rejection keeps the active policy", async () => {
    const r = await seed(store);
    const stricter = { ...ACME_POLICY, banned_terms: [...ACME_POLICY.banned_terms, "匯差"] };
    const proposed = await upsertPolicy(postDeps(store), AGENT, stricter);
    await expectHttp(ackPolicy(postDeps(store), HUMAN, "acme", { policy_sha256: proposed.active_sha256 }), 409, "STALE_VIEW");
    await expectHttp(rejectPolicy(postDeps(store), AGENT, "acme", { policy_sha256: proposed.pending_sha256 }), 403, "HUMAN_ONLY");

    const st = await ackPolicy(postDeps(store), HUMAN, "acme", { policy_sha256: proposed.pending_sha256 });
    expect(st).toMatchObject({ active_sha256: proposed.pending_sha256, pending_sha256: null, acked: true });
    const post = (await store.getPost(r.post_id))!;
    expect(post.policy_sha256).toBe(proposed.pending_sha256);
    expect(JSON.parse(post.lint_json).map((f: { code: string }) => f.code)).toContain("BANNED_TERM");

    const again = await upsertPolicy(postDeps(store), AGENT, ACME_POLICY);
    const rejected = await rejectPolicy(postDeps(store), HUMAN, "acme", { policy_sha256: again.pending_sha256 });
    expect(rejected).toMatchObject({ active_sha256: proposed.pending_sha256, pending_sha256: null });
    expect(store.auditLog.map((a) => a.action)).toEqual(expect.arrayContaining(["brand.policy_promoted", "brand.policy_rejected"]));
  });

  it("lists all registered brands with live draft/approved counts and OAuth status for the top-left switcher", async () => {
    const ac = await seed(store);
    await connect(store);
    await approvePost(postDeps(store), HUMAN, ac.post_id, { content_sha256: ac.content_sha256 });

    const atelierPolicy = {
      ...ACME_POLICY,
      brand_id: "atelier",
      display_name: "Atelier Kōbō",
      reply_link_allowed_domains: ["atelierkobo.example"],
    };
    await ingestBatch(postDeps(store), AGENT, {
      batch_id: "2026-W50-at",
      policy: atelierPolicy,
      posts: [
        { client_ref: "at-1", local_date: "2026-12-08", slot: "08:30", segments: [{ text: ONE_F }] },
        { client_ref: "at-2", local_date: "2026-12-08", slot: "19:30", segments: [{ text: ONE_F }] },
      ],
    });

    const summaries = await store.listBrands();
    expect(summaries).toHaveLength(2);
    expect(summaries.find((b) => b.id === "acme")).toMatchObject({
      id: "acme",
      threads_username: "acmepay",
      connected: true,
      policy_acked: true,
      draft_count: 0,
      approved_count: 1,
    });
    expect(summaries.find((b) => b.id === "atelier")).toMatchObject({
      id: "atelier",
      connected: false,
      policy_acked: false,
      draft_count: 2,
      approved_count: 0,
    });
  });
});

describe("pick 1 of N candidate groups (ThreadsRadar)", () => {
  let store: MemoryStore;
  let threads: FakeThreads;
  let pubDeps: PublisherDeps;

  beforeEach(() => {
    clock = new Date("2026-12-05T14:00:00.000Z");
    store = new MemoryStore();
    threads = new FakeThreads();
    pubDeps = {
      store,
      threads,
      decryptToken: tokenDecryptor(KEY),
      mediaUrl: (m) => `https://gate.example.com/media/${m.sha256}.${m.ext}`,
      now,
      sleep: async () => {},
    };
  });

  it("persists candidate_group and reviewer_note without altering canonicalPostHash", async () => {
    const plain = await seed(store, [ONE_F, TWO_F], "08:30", "2026-12-07");
    const { results } = await ingestBatch(postDeps(store), AGENT, {
      batch_id: "2026-W50-radar",
      policy: ACME_POLICY,
      candidate_group: "radar-2026-12-07-am",
      posts: [
        {
          client_ref: "opt-a",
          local_date: "2026-12-07",
          slot: "08:30",
          reviewer_note: "Source: Q4 FX Bulletin (2026-12-04) · Input: USD 250k",
          segments: [{ text: ONE_F }, { text: TWO_F }],
        },
      ],
    });
    expect(results[0]!.content_sha256).toBe(plain.content_sha256);
    expect(results[0]!.candidate_group).toBe("radar-2026-12-07-am");
    const stored = (await store.getPost(results[0]!.post_id))!;
    expect(stored.candidate_group).toBe("radar-2026-12-07-am");
    expect(stored.reviewer_note).toBe("Source: Q4 FX Bulletin (2026-12-04) · Input: USD 250k");
  });

  it("approving 1 candidate in a 3-option group auto-revokes the other 2 DRAFT siblings with audit logs, leaving unrelated drafts untouched", async () => {
    const { policy, results } = await ingestBatch(postDeps(store), AGENT, {
      batch_id: "radar-run-1",
      policy: ACME_POLICY,
      posts: [
        { client_ref: "opt-a", candidate_group: "radar-mon-am", local_date: "2026-12-07", slot: "08:30", segments: [{ text: ONE_F + "\n\nA" }] },
        { client_ref: "opt-b", candidate_group: "radar-mon-am", local_date: "2026-12-07", slot: "08:30", segments: [{ text: ONE_F + "\n\nB" }] },
        { client_ref: "opt-c", candidate_group: "radar-mon-am", local_date: "2026-12-07", slot: "08:30", segments: [{ text: ONE_F + "\n\nC" }] },
        { client_ref: "evening-solo", local_date: "2026-12-07", slot: "19:30", segments: [{ text: ONE_F + "\n\nSolo" }] },
      ],
    });
    await ackPolicy(postDeps(store), HUMAN, policy.brand_id, { policy_sha256: policy.active_sha256 });

    const [optA, optB, optC, solo] = results;
    await approvePost(postDeps(store), HUMAN, optB!.post_id, { content_sha256: optB!.content_sha256 });

    expect((await store.getPost(optB!.post_id))!.status).toBe("APPROVED");
    expect((await store.getPost(optA!.post_id))!.status).toBe("REVOKED");
    expect((await store.getPost(optC!.post_id))!.status).toBe("REVOKED");
    expect((await store.getPost(solo!.post_id))!.status).toBe("DRAFT");

    const sibAudits = store.auditLog.filter((a) => a.action === "post.sibling_revoked");
    expect(sibAudits).toHaveLength(2);
    expect(sibAudits.map((a) => a.post_id).sort()).toEqual([optA!.post_id, optC!.post_id].sort());
    expect(sibAudits[0]!.detail).toMatchObject({
      candidate_group: "radar-mon-am",
      chosen_post_id: optB!.post_id,
      via: "approve",
    });

    const summary = (await store.listBrands()).find((b) => b.id === "acme")!;
    expect(summary.draft_count).toBe(1);
    expect(summary.approved_count).toBe(1);
  });

  it("publishNow on a DRAFT candidate publishes the winner and auto-revokes sibling drafts", async () => {
    const { policy, results } = await ingestBatch(postDeps(store), AGENT, {
      batch_id: "radar-run-2",
      policy: ACME_POLICY,
      candidate_group: "radar-tue-am",
      posts: [
        { client_ref: "opt-1", local_date: "2026-12-08", slot: "08:30", segments: [{ text: ONE_F + "\n\n1" }] },
        { client_ref: "opt-2", local_date: "2026-12-08", slot: "08:30", segments: [{ text: ONE_F + "\n\n2" }] },
        { client_ref: "opt-3", local_date: "2026-12-08", slot: "08:30", segments: [{ text: ONE_F + "\n\n3" }] },
      ],
    });
    await ackPolicy(postDeps(store), HUMAN, policy.brand_id, { policy_sha256: policy.active_sha256 });
    await connect(store);

    const [c1, c2, c3] = results;
    const { outcome, post } = await publishNowPost(postDeps(store), pubDeps, HUMAN, c1!.post_id, { content_sha256: c1!.content_sha256 });
    expect(outcome.result).toBe("PUBLISHED");
    expect(post.status).toBe("PUBLISHED");
    expect((await store.getPost(c2!.post_id))!.status).toBe("REVOKED");
    expect((await store.getPost(c3!.post_id))!.status).toBe("REVOKED");
    expect(store.auditLog.filter((a) => a.action === "post.sibling_revoked" && a.detail?.via === "publish_now")).toHaveLength(2);
  });

  it("rejects malformed candidate_group or oversized reviewer_note", async () => {
    await expectHttp(
      ingestBatch(postDeps(store), AGENT, {
        batch_id: "bad-cg",
        policy: ACME_POLICY,
        posts: [{ client_ref: "a", candidate_group: "bad space/slash", local_date: "2026-12-08", slot: "08:30", segments: [{ text: ONE_F }] }],
      }),
      400,
      "BAD_CANDIDATE_GROUP",
    );
    await expectHttp(
      ingestBatch(postDeps(store), AGENT, {
        batch_id: "bad-rn",
        policy: ACME_POLICY,
        posts: [{ client_ref: "a", reviewer_note: "x".repeat(2001), local_date: "2026-12-08", slot: "08:30", segments: [{ text: ONE_F }] }],
      }),
      400,
      "BAD_REVIEWER_NOTE",
    );
  });
});

describe("threads insights scoreboard & top hooks export", () => {
  let store: MemoryStore;
  let threads: FakeThreads;
  let pubDeps: PublisherDeps;
  let insDeps: InsightsDeps;

  beforeEach(() => {
    clock = new Date("2026-12-05T14:00:00.000Z");
    store = new MemoryStore();
    threads = new FakeThreads();
    pubDeps = {
      store,
      threads,
      decryptToken: tokenDecryptor(KEY),
      mediaUrl: (m) => `https://gate.example.com/media/${m.sha256}.${m.ext}`,
      now,
      sleep: async () => {},
    };
    insDeps = {
      store,
      threads,
      decryptToken: tokenDecryptor(KEY),
      now,
    };
  });

  it("parses both values[] and total_value shapes from Meta Threads Insights payloads", () => {
    const parsed = parseMediaInsightsResponse({
      data: [
        { name: "views", values: [{ value: 2450 }] },
        { name: "likes", total_value: { value: 68 } },
        { name: "replies", values: [{ value: 19 }] },
        { name: "reposts", values: [{ value: 11 }] },
        { name: "quotes", values: [{ value: 4 }] },
        { name: "unknown_metric", values: [{ value: 999 }] },
      ],
    });
    expect(parsed).toEqual({ views: 2450, likes: 68, replies: 19, reposts: 11, quotes: 4, shares: null });
  });

  it("ThreadsClient.getMediaInsights falls back cleanly if Meta rejects in-development metrics with 400, but fails immediately on permission errors", async () => {
    const seenUrls: string[] = [];
    const client = new ThreadsClient(
      { graphBase: "https://graph.threads.com/v1.0", oauthBase: "https://graph.threads.com", appId: "1", appSecret: "s" },
      async (input) => {
        const url = String(input);
        seenUrls.push(url);
        if (url.includes("shares")) {
          return new Response(JSON.stringify({ error: { message: "Invalid metric shares", code: 100 } }), { status: 400 });
        }
        return new Response(
          JSON.stringify({
            data: [
              { name: "views", values: [{ value: 1200 }] },
              { name: "likes", values: [{ value: 30 }] },
              { name: "replies", values: [{ value: 9 }] },
              { name: "reposts", values: [{ value: 5 }] },
              { name: "quotes", values: [{ value: 2 }] },
            ],
          }),
          { status: 200 },
        );
      },
    );
    const metrics = await client.getMediaInsights("18001", "tok");
    expect(seenUrls).toHaveLength(2);
    expect(metrics).toEqual({ views: 1200, likes: 30, replies: 9, reposts: 5, quotes: 2, shares: null });

    let permCalls = 0;
    const permClient = new ThreadsClient(
      { graphBase: "https://graph.threads.com/v1.0", oauthBase: "https://graph.threads.com", appId: "1", appSecret: "s" },
      async () => {
        permCalls++;
        return new Response(JSON.stringify({ error: { message: "Missing threads_manage_insights", code: 10 } }), { status: 400 });
      },
    );
    await expect(permClient.getMediaInsights("18001", "tok")).rejects.toBeInstanceOf(ThreadsApiError);
    expect(permCalls).toBe(1);
  });

  it("syncs published posts, ranks Top Hooks & topics, exposes parsed insights, and honors minAgeMs throttle", async () => {
    const p1 = await seed(store, ["Hook Alpha: why wire spreads cost more than fees.\n\nData point.", TWO_F], "08:30", "2026-12-07");
    const p2 = await seed(store, ["Hook Beta: 3 pre-close controls every controller checks.", TWO_F], "12:30", "2026-12-07");
    await editPost(postDeps(store), AGENT, p1.post_id, { topic_tag: "TreasuryOps" });
    await editPost(postDeps(store), AGENT, p2.post_id, { topic_tag: "PaymentControls" });
    const p1Fresh = (await store.getPost(p1.post_id))!;
    const p2Fresh = (await store.getPost(p2.post_id))!;
    await connect(store);

    const r1 = await publishNowPost(postDeps(store), pubDeps, HUMAN, p1Fresh.id, { content_sha256: p1Fresh.content_sha256 });
    const r2 = await publishNowPost(postDeps(store), pubDeps, HUMAN, p2Fresh.id, { content_sha256: p2Fresh.content_sha256 });
    const m1 = (JSON.parse(r1.post.published_json) as { media_id: string }[])[0]!.media_id;
    const m2 = (JSON.parse(r2.post.published_json) as { media_id: string }[])[0]!.media_id;

    threads.insightsByMedia.set(m1, { views: 4100, likes: 80, replies: 24, reposts: 15, quotes: 4, shares: 20 });
    threads.insightsByMedia.set(m2, { views: 900, likes: 18, replies: 2, reposts: 1, quotes: 0, shares: 2 });

    const syncRes = await syncBrandInsights(insDeps, "acme", { days: 30, actor: HUMAN.kind === "human" ? HUMAN.email : undefined });
    expect(syncRes.synced).toBe(2);
    expect(syncRes.failed).toBe(0);
    expect(syncRes.summary.totals).toEqual({ views: 5000, likes: 98, replies: 26, reposts: 16, quotes: 4, shares: 22 });
    expect(syncRes.summary.top_hooks[0]!.post_id).toBe(p1.post_id);
    expect(syncRes.summary.top_hooks[0]!.topic_tag).toBe("TreasuryOps");
    expect(syncRes.summary.by_topic[0]!.topic_tag).toBe("TreasuryOps");

    const presented = presentPost((await store.getPost(p1.post_id))!);
    expect(presented.insights?.views).toBe(4100);
    expect(presented.insights?.replies).toBe(24);

    // 5 minutes later with 15-minute agent throttle -> both posts skipped (0 Meta API calls)
    clock = new Date(clock.getTime() + 5 * 60_000);
    const beforeCalls = threads.calls.filter((c) => c.op === "insights").length;
    const throttled = await syncBrandInsights(insDeps, "acme", { days: 30, minAgeMs: 15 * 60_000 });
    expect(throttled.synced).toBe(0);
    expect(throttled.skipped).toBe(2);
    expect(threads.calls.filter((c) => c.op === "insights").length).toBe(beforeCalls);
  });

  it("refuses insights sync on DRAFT posts and records structured MISSING_INSIGHTS_SCOPE without crashing cron", async () => {
    const draft = await seed(store);
    await connect(store);
    await expectHttp(syncPostInsights(insDeps, draft.post_id), 409, "NOT_PUBLISHED");

    const pub = await publishNowPost(postDeps(store), pubDeps, HUMAN, draft.post_id, { content_sha256: draft.content_sha256 });
    const mediaId = (JSON.parse(pub.post.published_json) as { media_id: string }[])[0]!.media_id;
    threads.insightsByMedia.set(mediaId, new ThreadsApiError("Missing scope", 400, false, { error: { code: 10 } }));

    const cronRes = await syncRecentInsights(insDeps, { days: 30, limit: 10 });
    expect(cronRes).toEqual({ checked: 1, synced: 0, native_synced: 0, failed: 1 });
    const row = (await store.getPost(draft.post_id))!;
    expect(presentPost(row).insights?.error).toBe("MISSING_INSIGHTS_SCOPE");
    const summary = await buildInsightsSummary(store, "acme", 30, now());
    expect(summary.published_posts).toBe(1);
    expect(summary.synced_posts).toBe(0);
  });

  it("discovers native phone posts via GET /{user_id}/threads, excludes REPOST_FACADE, and keeps Maker-Checker posts ledger pure", async () => {
    const managed = await seed(store, ["Managed hook via threadsgate.", TWO_F], "08:30", "2026-12-07");
    await connect(store);
    const pub = await publishNowPost(postDeps(store), pubDeps, HUMAN, managed.post_id, { content_sha256: managed.content_sha256 });
    const managedMediaId = (JSON.parse(pub.post.published_json) as { media_id: string }[])[0]!.media_id;

    threads.userThreads = [
      { id: managedMediaId, media_type: "TEXT_POST", text: "Managed hook via threadsgate.", timestamp: now().toISOString(), permalink: "https://threads.com/p/managed" },
      { id: "native_phone_1", media_type: "TEXT_POST", text: "Spontaneous phone post written on the train.", timestamp: now().toISOString(), permalink: "https://threads.com/p/native1", topic_tag: "FieldNotes" },
      { id: "repost_ignored", media_type: "REPOST_FACADE", text: "Someone else's post", timestamp: now().toISOString() },
    ];
    threads.insightsByMedia.set(managedMediaId, { views: 300, likes: 5, replies: 1, reposts: 0, quotes: 0, shares: 0 });
    threads.insightsByMedia.set("native_phone_1", { views: 2400, likes: 45, replies: 12, reposts: 6, quotes: 2, shares: 9 });
    threads.userInsights = { followers_count: 512, views: 3100, clicks: 88 };

    const res = await syncBrandInsights(insDeps, "acme", { days: 30 });
    expect(res.synced).toBe(2);
    expect(res.native_synced).toBe(1);
    expect(res.summary.published_posts).toBe(2);
    expect(res.summary.managed_posts).toBe(1);
    expect(res.summary.native_posts).toBe(1);
    expect(res.summary.account.followers_count).toBe(512);
    expect(res.summary.account.link_clicks_30d).toBe(88);
    expect(res.summary.top_hooks[0]!.source).toBe("native");
    expect(res.summary.top_hooks[0]!.post_id).toBeNull();
    expect(res.summary.top_hooks[0]!.media_id).toBe("native_phone_1");
    expect(res.summary.totals.views).toBe(2700);
    // Maker-Checker `posts` ledger remains strictly pure (only 1 governed post, 0 native rows mixed in)
    expect(store.posts.size).toBe(1);
  });

  it("records and lists ThreadsRadar topic intelligence runs", async () => {
    await seed(store);
    const saved = await recordRadarRun(
      store,
      AGENT,
      {
        brand_id: "acme",
        market: "US",
        summary: "Found 2 high-signal fintech stories.",
        candidate_group: "radar-us-1",
        topics: [
          {
            title: "Treasury FX spread widening",
            angle: "Compare 140 bps hidden spread against flat wire fee",
            market: "US",
            source_name: "Reuters",
            source_url: "https://example.com/fx",
            heat_score: 91,
            status: "drafted",
            reason: "Option A in queue",
            candidate_group: "radar-us-1",
          },
          {
            title: "Already covered topic",
            angle: "Dup",
            heat_score: 40,
            status: "skipped_dup",
            reason: "Duplicate of last week",
          },
        ],
      },
      now(),
    );
    expect(saved.topics).toHaveLength(2);
    expect(saved.topics[0]!.heat_score).toBe(91);
    const list = await listBrandRadarRuns(store, "acme", 10);
    expect(list).toHaveLength(1);
    expect(list[0]!.candidate_group).toBe("radar-us-1");
  });

  it("enforces human-only web analytics connector config, blocks SSRF URLs, and normalizes payment funnel metrics", async () => {
    await seed(store);
    // Agent cannot configure or mutate external pull URLs (SSRF separation of duties)
    await expectHttp(
      configureBrandWebAnalytics(store, AGENT, "acme", KEY, { web_analytics_url: "https://analytics.example.com/summary" }, now()),
      403,
      "FORBIDDEN",
    );
    // Private / non-HTTPS URLs rejected
    for (const bad of ["http://example.com/api", "https://127.0.0.1/api", "https://169.254.169.254/latest", "https://localhost:8787/api", "https://db.internal/stats"]) {
      expect(() => validateAnalyticsUrl(bad)).toThrow(HttpError);
    }

    // Human configures valid HTTPS endpoint with AES-GCM encrypted Bearer token
    const cfg = await configureBrandWebAnalytics(
      store,
      HUMAN,
      "acme",
      KEY,
      { web_analytics_url: "https://analytics.example.com/api/summary", bearer_token: "secret-read-key" },
      now(),
    );
    expect(cfg).toEqual({ configured_url: "https://analytics.example.com/api/summary", has_token: true });

    const brand = (await store.getBrand("acme"))!;
    expect(brand.web_analytics_token_ciphertext).not.toBe("secret-read-key");

    // Server-to-server pull sends decrypted Bearer token and normalizes compact site summary into conversion funnel
    let capturedAuth = "";
    const pulled = await pullBrandWebAnalytics(store, brand, KEY, {
      days: 30,
      now: now(),
      fetcher: (async (_input: RequestInfo | URL, init?: RequestInit) => {
        capturedAuth = (init?.headers as Record<string, string>)?.authorization ?? "";
        return new Response(
          JSON.stringify({
            ok: true,
            days: 30,
            bySource: [{ utm_source: "threads", utm_medium: "social", utm_campaign: "us", visits: 18 }],
            byPage: [{ landing_path: "/global-salary/nyc-vs-london", visits: 12, utm_source: "threads" }],
            byContent: [{ utm_content: "ny-vp-a", utm_source: "threads", landing_path: "/global-salary/nyc-vs-london", visits: 9 }],
            byEvent: [
              { event_name: "page_visit", count: 18 },
              { event_name: "calc_run", count: 11 },
              { event_name: "tip_modal_open", count: 4 },
              { event_name: "tip_outbound_click", count: 2 },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }) as typeof fetch,
    });
    expect(capturedAuth).toBe("Bearer secret-read-key");
    expect(pulled.error).toBeNull();
    expect(pulled.data?.totals).toEqual({ visits: 18, tool_uses: 11, payment_opens: 4, payment_clicks: 2 });
    expect(pulled.data?.by_page[0]!.path).toBe("/global-salary/nyc-vs-london");

    // Agent push mode also works for sites without a pull endpoint
    const pushed = await pushWebAnalyticsSnapshot(
      store,
      AGENT,
      {
        brand_id: "acme",
        window_days: 14,
        site_url: "https://acme.example.com",
        byEvent: [
          { event_name: "page_view", count: 23 },
          { event_name: "tool_complete", count: 28 },
          { event_name: "tip_sheet_open", count: 4 },
          { event_name: "tip_hk15_click", count: 1 },
        ],
      },
      now(),
    );
    expect(pushed.data?.totals).toEqual({ visits: 23, tool_uses: 28, payment_opens: 4, payment_clicks: 1 });
    const loaded = await getBrandWebAnalytics(store, "acme", 14);
    expect(loaded.data?.totals.payment_clicks).toBe(1);
    expect(normalizeWebAnalyticsPayload({ byEvent: [{ event_name: "page_visit", count: 5 }] }, 30).totals.visits).toBe(5);
  });

  it("enforces Maker-Checker lifecycle on two-way Radar human->agent draft requests", async () => {
    const store = new MemoryStore();
    await upsertPolicy(postDeps(store), AGENT, ACME_POLICY);
    await ackPolicy(postDeps(store), HUMAN, "acme", { policy_sha256: (await store.getBrand("acme"))!.policy_sha256 });

    // Maker agent CANNOT create human draft requests
    await expect(
      createRadarDraftRequest(store, AGENT, { brand_id: "acme", topic_title: "Agent trying to queue itself" }, now()),
    ).rejects.toMatchObject({ code: "HUMAN_REQUIRED" });

    // Human creates a draft request from a watching Radar topic
    const created = await createRadarDraftRequest(
      store,
      HUMAN,
      {
        brand_id: "acme",
        radar_run_id: "rad_1",
        topic_title: "FedNow B2B Batch Limit Expansion",
        angle: "Friday cutoff fee trap",
        market: "US",
        source_name: "Fed Services",
        source_url: "https://acme.example.com/fednow",
        human_note: "Use Archetype E chat format",
      },
      now(),
    );
    expect(created.created).toBe(true);
    expect(created.request.status).toBe("PENDING");
    expect(created.request.requested_by).toBe(HUMAN.email);

    // Duplicate PENDING request for exact same title is idempotent
    const dup = await createRadarDraftRequest(
      store,
      HUMAN,
      { brand_id: "acme", topic_title: "  fednow b2b batch limit expansion  " },
      now(),
    );
    expect(dup.created).toBe(false);
    expect(dup.request.id).toBe(created.request.id);

    // Agent polls pending requests
    const pending = await listBrandRadarDraftRequests(store, "acme", "PENDING", 10);
    expect(pending).toHaveLength(1);
    expect(pending[0]!.human_note).toBe("Use Archetype E chat format");

    // Agent CANNOT cancel a human request
    await expect(cancelRadarDraftRequest(store, AGENT, created.request.id, now())).rejects.toMatchObject({
      code: "HUMAN_REQUIRED",
    });

    // Fulfill requires a real post belonging to the SAME brand
    await expect(
      fulfillRadarDraftRequest(store, AGENT, created.request.id, { post_id: "missing_post" }, now()),
    ).rejects.toMatchObject({ code: "POST_NOT_FOUND" });

    // Create a post on a different brand and verify cross-brand fulfill is blocked
    const betaPolicy = { ...ACME_POLICY, brand_id: "beta", display_name: "Beta" };
    await upsertPolicy(postDeps(store), AGENT, betaPolicy);
    await ackPolicy(postDeps(store), HUMAN, "beta", { policy_sha256: (await store.getBrand("beta"))!.policy_sha256 });
    const betaBatch = await ingestBatch(postDeps(store), AGENT, {
      brand_id: "beta",
      batch_id: "b_beta",
      policy: betaPolicy,
      posts: [{ client_ref: "b1", local_date: "2026-12-07", slot: "08:30", segments: [{ text: ONE_F, media: [] }] }],
    });
    await expect(
      fulfillRadarDraftRequest(store, AGENT, created.request.id, { post_id: betaBatch.results[0]!.post_id }, now()),
    ).rejects.toMatchObject({ code: "BRAND_MISMATCH" });

    // Ingest draft on acme and fulfill cleanly
    const acmeBatch = await ingestBatch(postDeps(store), AGENT, {
      brand_id: "acme",
      batch_id: "b_acme",
      policy: ACME_POLICY,
      posts: [{ client_ref: "a1", local_date: "2026-12-07", slot: "08:30", segments: [{ text: ONE_F, media: [] }] }],
    });
    const fulfilled = await fulfillRadarDraftRequest(
      store,
      AGENT,
      created.request.id,
      { post_id: acmeBatch.results[0]!.post_id },
      now(),
    );
    expect(fulfilled.status).toBe("FULFILLED");
    expect(fulfilled.fulfilled_post_id).toBe(acmeBatch.results[0]!.post_id);
    expect(await listBrandRadarDraftRequests(store, "acme", "PENDING", 10)).toHaveLength(0);

    // Human can create & cancel a second custom request
    const second = await createRadarDraftRequest(store, HUMAN, { brand_id: "acme", topic_title: "Custom Q4 angle" }, now());
    const cancelled = await cancelRadarDraftRequest(store, HUMAN, second.request.id, now());
    expect(cancelled.status).toBe("CANCELLED");
    // Cannot fulfill a cancelled request
    await expect(
      fulfillRadarDraftRequest(store, AGENT, second.request.id, { post_id: acmeBatch.results[0]!.post_id }, now()),
    ).rejects.toMatchObject({ code: "REQUEST_NOT_PENDING" });
  });
});


