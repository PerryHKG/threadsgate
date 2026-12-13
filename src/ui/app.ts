/**
 * threadsgate simulator: review the week's queue, see each post rendered the way
 * Threads renders it, tune spacing, and approve the exact bytes you saw.
 */
import type { MediaRef, Segment } from "../core/hash";
import { hasBlocking, lintSegments, type LintFinding } from "../core/lint";
import { stripJpegMetadataSegments } from "../core/media";
import { slotToUtcIso, utcToLocal } from "../core/schedule";
import { THREADS_MAX_CHARS, countThreadsChars, linkRanges, normalizeNewlines } from "../core/text";
import {
  ApiError,
  DemoApi,
  HttpApi,
  type Api,
  type AuditItem,
  type Brand,
  type BrandSummary,
  type InsightsSummary,
  type Post,
  type PostInsights,
  type RadarDraftRequestInput,
  type RadarDraftRequestView,
  type RadarRunView,
  type WebAnalyticsView,
} from "./api";
import { renderAnalyticsView, renderRadarView, type AnalyticsOriginFilter } from "./control-tower";
import { append, clear, h, icon } from "./dom";
import { addDays, defaultWeekStart, mondayOf, weekRange } from "./week";

type AppTab = "queue" | "radar" | "analytics";

interface Draft {
  segments: Segment[];
  is_made_with_ai: boolean;
  topic_tag: string | null;
  local_date: string;
  slot: string;
}

interface LightboxState {
  segIndex: number;
  mediaIndex: number;
}

interface PublishingState {
  postId: string;
  handle: string;
  elapsedSec: number;
}

interface PublishNotice {
  kind: "ok" | "err";
  title: string;
  detail: string;
  links: { label: string; url: string }[];
}

interface State {
  api: Api;
  me: string;
  tab: AppTab;
  brands: BrandSummary[];
  brandMenuOpen: boolean;
  brand: Brand | null;
  insights: InsightsSummary | null;
  radarRuns: RadarRunView[];
  radarRequests: RadarDraftRequestView[];
  radarRequestKey: string | null;
  customTopicOpen: boolean;
  webAnalytics: WebAnalyticsView | null;
  analyticsFilter: AnalyticsOriginFilter;
  webConfigOpen: boolean;
  weekStart: string;
  posts: Post[];
  selectedId: string | null;
  draft: Draft | null;
  audit: AuditItem[];
  lightbox: LightboxState | null;
  publishing: PublishingState | null;
  publishNotice: PublishNotice | null;
  dark: boolean;
  busy: boolean;
}

const EDITABLE = new Set(["DRAFT", "APPROVED", "REVOKED", "FAILED"]);
const STATUS_LABEL: Record<string, string> = {
  DRAFT: "Draft",
  APPROVED: "Approved",
  PUBLISHING: "Publishing",
  PUBLISHED: "Published",
  FAILED: "Failed",
  RECONCILE_MISMATCH: "Mismatch",
  REVOKED: "Revoked",
};

const params = new URLSearchParams(location.search);
const isDemo =
  params.has("demo") || location.pathname.startsWith("/demo/") || (globalThis as { THREADSGATE_DEMO?: boolean }).THREADSGATE_DEMO === true;
const initialTabParam = params.get("tab");
const initialTab: AppTab = initialTabParam === "radar" || initialTabParam === "analytics" ? initialTabParam : "queue";

const state: State = {
  api: isDemo ? new DemoApi() : new HttpApi(),
  me: "",
  tab: initialTab,
  brands: [],
  brandMenuOpen: false,
  brand: null,
  insights: null,
  radarRuns: [],
  radarRequests: [],
  radarRequestKey: null,
  customTopicOpen: false,
  webAnalytics: null,
  analyticsFilter: "all",
  webConfigOpen: false,
  weekStart: "",
  posts: [],
  selectedId: null,
  draft: null,
  audit: [],
  lightbox: null,
  publishing: null,
  publishNotice: null,
  dark: params.get("theme") === "dark",
  busy: false,
};

const root = document.getElementById("app") as HTMLElement;

// ---------------------------------------------------------------- helpers

const selected = (): Post | null => state.posts.find((p) => p.id === state.selectedId) ?? null;

function tz(): string {
  return state.brand?.timezone ?? "Asia/Hong_Kong";
}

function setTab(nextTab: AppTab): void {
  if (state.tab !== "queue" || nextTab === "queue" || confirmDiscard()) {
    state.tab = nextTab;
    const u = new URL(location.href);
    if (nextTab === "queue") u.searchParams.delete("tab");
    else u.searchParams.set("tab", nextTab);
    history.replaceState(null, "", u.toString());
    render();
  }
}

function rememberBrandUrl(brandId: string): void {
  try {
    localStorage.setItem("tg_last_brand", brandId);
  } catch {
    // Ignore private-browsing storage quota errors
  }
  const next = new URL(location.href);
  next.searchParams.set("brand", brandId);
  next.searchParams.delete("week");
  history.replaceState(null, "", next.toString());
}

function draftOf(p: Post): Draft {
  const { date, time } = utcToLocal(p.scheduled_at, tz());
  return {
    segments: JSON.parse(JSON.stringify(p.segments)) as Segment[],
    is_made_with_ai: p.is_made_with_ai,
    topic_tag: p.topic_tag,
    local_date: date,
    slot: time,
  };
}

function draftScheduledIso(d: Draft): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d.local_date) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(d.slot)) return null;
  try {
    return slotToUtcIso(d.local_date, d.slot, tz());
  } catch {
    return null;
  }
}

function worldClocks(iso: string): string {
  const dt = new Date(iso);
  const fmtZone = (zone: string, label: string) => {
    const wk = new Intl.DateTimeFormat("en-GB", { timeZone: zone, weekday: "short" }).format(dt);
    const tm = new Intl.DateTimeFormat("en-GB", { timeZone: zone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(dt);
    return `${label} ${wk} ${tm}`;
  };
  return `${fmtZone("Europe/London", "LDN")} · ${fmtZone("America/New_York", "NYC")}`;
}

function isDirty(): boolean {
  const p = selected();
  if (!p || !state.draft) return false;
  return JSON.stringify(draftOf(p)) !== JSON.stringify(state.draft);
}

function localParts(iso: string): { date: string; time: string; weekday: string } {
  const { date, time } = utcToLocal(iso, tz());
  const weekday = new Intl.DateTimeFormat("en-GB", { timeZone: tz(), weekday: "short" }).format(new Date(iso));
  return { date, time, weekday };
}

function dayLabel(localDate: string): string {
  const d = new Date(`${localDate}T12:00:00Z`);
  return new Intl.DateTimeFormat("en-GB", { weekday: "long", day: "numeric", month: "short", timeZone: "UTC" }).format(d);
}

let toastTimer: number | undefined;
function toast(msg: string, kind: "ok" | "err" = "ok", ms = 3800): void {
  let el = document.getElementById("toast");
  if (!el) {
    el = h("div", { id: "toast", class: "toast", role: "status", "aria-live": "polite" });
    document.body.appendChild(el);
  }
  el.textContent = msg;
  el.className = `toast show ${kind}`;
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => (el.className = "toast"), ms);
}

async function run(label: string, fn: () => Promise<void>): Promise<void> {
  if (state.busy) return;
  state.busy = true;
  render();
  try {
    await fn();
  } catch (e) {
    const msg = e instanceof ApiError ? `${e.code}: ${e.message}` : e instanceof Error ? e.message : String(e);
    toast(`${label} failed — ${msg}`, "err");
  } finally {
    state.busy = false;
    render();
  }
}

function confirmDiscard(): boolean {
  return !isDirty() || window.confirm("You have unsaved edits. Discard them?");
}

// ---------------------------------------------------------------- screen-cap re-baker

function loadImageElement(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.decoding = "async";
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("Could not decode image for screen-cap re-bake"));
    img.src = src;
  });
}

/**
 * Browser-native equivalent of taking a cell-phone screenshot:
 *   1. Decodes rendered pixels in the browser display pipeline
 *   2. Trims 0.8% outer frame & resamples to mobile screen width (<= 1080px)
 *   3. Composites onto an opaque #ffffff 2D canvas & encodes fresh JPEG (0.91)
 *   4. Strips any wide-gamut ICC/APP1..APP15 markers so 0% C2PA/EXIF/IPTC remains
 */
async function rasterizeAsPhoneScreencap(srcUrl: string): Promise<Uint8Array> {
  const img = await loadImageElement(srcUrl);
  const nw = img.naturalWidth || img.width || 1080;
  const nh = img.naturalHeight || img.height || 1350;
  const trimX = nw >= 200 ? Math.max(1, Math.round(nw * 0.008)) : 0;
  const trimY = nh >= 200 ? Math.max(1, Math.round(nh * 0.008)) : 0;
  const cropW = Math.max(1, nw - trimX * 2);
  const cropH = Math.max(1, nh - trimY * 2);
  const targetW = cropW > 1080 ? 1080 : cropW > 400 ? cropW - 2 : cropW;
  const targetH = Math.max(1, Math.round(cropH * (targetW / cropW)));

  const canvas = document.createElement("canvas");
  canvas.width = targetW;
  canvas.height = targetH;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("2D canvas unavailable");
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, targetW, targetH);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(img, trimX, trimY, cropW, cropH, 0, 0, targetW, targetH);

  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("Canvas JPEG encode failed"))), "image/jpeg", 0.91);
  });
  const raw = new Uint8Array(await blob.arrayBuffer());
  return stripJpegMetadataSegments(raw);
}

async function rebakeScreencap(segIndex: number, onlyMediaIndex?: number): Promise<void> {
  const p = selected();
  const d = state.draft;
  if (!p || !d || !state.brand || !EDITABLE.has(p.status)) return;
  const seg = d.segments[segIndex];
  if (!seg || seg.media.length === 0) return;

  await run("Screen-cap re-bake", async () => {
    const indices = onlyMediaIndex !== undefined ? [onlyMediaIndex] : seg.media.map((_, idx) => idx);
    let baked = 0;
    for (const idx of indices) {
      const m = seg.media[idx];
      if (!m) continue;
      const cleanJpeg = await rasterizeAsPhoneScreencap(state.api.mediaUrl(m));
      const uploaded = await state.api.putMedia(cleanJpeg, "image/jpeg");
      const nextRef: MediaRef = { sha256: uploaded.sha256, ext: uploaded.ext };
      if (m.alt_text) nextRef.alt_text = m.alt_text;
      seg.media[idx] = nextRef;
      baked++;
    }
    if (!state.brand!.policy.require_ai_label) {
      d.is_made_with_ai = false;
    }
    toast(`Screen-cap re-baked ${baked} photo(s) (1080px clean JPEG · 0% C2PA/EXIF) — Save to lock hash`);
  });
}

// ---------------------------------------------------------------- data flow

async function refreshBrands(): Promise<void> {
  try {
    state.brands = await state.api.brands();
  } catch {
    // Non-fatal fallback if older backend lacks /brands/list
  }
}

async function refreshInsightsSummary(): Promise<void> {
  if (!state.brand) return;
  try {
    state.insights = await state.api.insights(state.brand.id, 30);
  } catch {
    state.insights = null;
  }
}

async function refreshRadar(): Promise<void> {
  if (!state.brand) return;
  const [runs, reqs] = await Promise.all([
    state.api.radarRuns(state.brand.id, 15).catch(() => [] as RadarRunView[]),
    state.api.radarRequests(state.brand.id, 30).catch(() => [] as RadarDraftRequestView[]),
  ]);
  state.radarRuns = runs;
  state.radarRequests = reqs;
}

async function submitDraftRequest(input: RadarDraftRequestInput): Promise<void> {
  await run("Request Studio draft", async () => {
    await state.api.requestRadarDraft(input);
    state.radarRequestKey = null;
    state.customTopicOpen = false;
    await refreshRadar();
    toast("Queued topic for ThreadsRadar × Studio — prioritized on next run");
  });
}

async function cancelDraftRequest(id: string): Promise<void> {
  await run("Cancel draft request", async () => {
    await state.api.cancelRadarDraftRequest(id);
    await refreshRadar();
    toast("Draft request cancelled");
  });
}

async function refreshWebSnapshot(): Promise<void> {
  if (!state.brand) return;
  try {
    state.webAnalytics = await state.api.webAnalytics(state.brand.id, 30);
  } catch {
    state.webAnalytics = null;
  }
}

async function triggerWebPull(): Promise<void> {
  if (!state.brand) return;
  const brandId = state.brand.id;
  await run("Sync website analytics", async () => {
    const view = await state.api.refreshWebAnalytics(brandId, 30);
    state.webAnalytics = view;
    if (view.error) {
      toast(`Web pull error: ${view.error}`, "err");
    } else {
      toast(`Synced website funnel · ${view.data?.totals.visits ?? 0} visits · ${view.data?.totals.payment_clicks ?? 0} payment clicks`);
    }
  });
}

async function saveWebConnector(url: string, token: string): Promise<void> {
  if (!state.brand) return;
  const brandId = state.brand.id;
  await run("Save site connector", async () => {
    const cfg = await state.api.configureWebAnalytics(brandId, {
      web_analytics_url: url.trim(),
      ...(token.trim() ? { bearer_token: token.trim() } : {}),
    });
    state.webConfigOpen = false;
    state.brand = await state.api.brand(brandId);
    if (cfg.configured_url) {
      state.webAnalytics = await state.api.refreshWebAnalytics(brandId, 30);
      toast(state.webAnalytics.error ? `Saved URL, pull note: ${state.webAnalytics.error}` : "Site connector saved and synced", state.webAnalytics.error ? "err" : "ok");
    } else {
      await refreshWebSnapshot();
      toast("Site pull connector cleared");
    }
  });
}

async function jumpToManagedPost(postId: string | null, candidateGroup: string | null): Promise<void> {
  if (!state.brand) return;
  await run("Open post", async () => {
    state.tab = "queue";
    const u = new URL(location.href);
    u.searchParams.delete("tab");
    history.replaceState(null, "", u.toString());

    const matchInCurrent =
      (postId && state.posts.find((p) => p.id === postId)) ||
      (candidateGroup && state.posts.find((p) => p.candidate_group === candidateGroup));
    if (matchInCurrent) {
      await selectPost(matchInCurrent.id);
      return;
    }

    // Check recent/upcoming weeks around today if the post is not in the currently loaded week
    const base = defaultWeekStart(tz());
    for (const offset of [0, 7, -7, 14, -14, -21, -28]) {
      const candidate = addDays(base, offset);
      const { from, to } = weekRange(candidate, tz());
      const probe = await state.api.posts(state.brand!.id, from, to);
      const hit =
        (postId && probe.find((p) => p.id === postId)) ||
        (candidateGroup && probe.find((p) => p.candidate_group === candidateGroup));
      if (hit) {
        state.weekStart = candidate;
        state.posts = probe;
        await selectPost(hit.id);
        return;
      }
    }
    toast("Draft is outside the current window — use week arrows to locate it");
  });
}

async function refreshPostMetrics(postId: string): Promise<void> {
  await run("Refresh insights", async () => {
    const updated = await state.api.refreshPostInsights(postId);
    replacePost(updated);
    await selectPost(updated.id);
    await refreshInsightsSummary();
    if (updated.insights?.error) {
      toast(`Insights note: ${updated.insights.error}`, "err");
    } else {
      const v = updated.insights?.views;
      const r = updated.insights?.replies;
      toast(`Synced from Threads${v !== null && v !== undefined ? ` · ${fmtMetric(v)} views` : ""}${r !== null && r !== undefined ? ` · ${fmtMetric(r)} replies` : ""}`);
    }
  });
}

async function refreshBrandMetrics(): Promise<void> {
  if (!state.brand) return;
  const brandId = state.brand.id;
  await run("Sync 30d insights", async () => {
    const res = await state.api.refreshBrandInsights(brandId, 30);
    state.insights = res.summary;
    await loadWeek();
    const nativeNote = res.native_synced ? ` (${res.native_synced} native/phone)` : "";
    toast(
      res.failed > 0
        ? `Synced ${res.synced} post(s)${nativeNote}, ${res.failed} failed`
        : `Synced ${res.synced} post(s)${nativeNote} from Threads`,
      res.failed > 0 ? "err" : "ok",
    );
  });
}

const STALE_DRAFT_GRACE_MS = 2 * 3600_000;

function siblingsOf(p: Post): Post[] {
  if (!p.candidate_group) return [p];
  return state.posts.filter((x) => x.candidate_group === p.candidate_group);
}

function optionLetter(idx: number): string {
  return String.fromCharCode(65 + (idx % 26));
}

function isStaleDraft(p: Post): boolean {
  return p.status === "DRAFT" && Date.parse(p.scheduled_at) + STALE_DRAFT_GRACE_MS < Date.now();
}

function isAutoCollapsed(p: Post): boolean {
  if (isStaleDraft(p)) return true;
  if (p.status === "REVOKED" && p.candidate_group) {
    const group = siblingsOf(p);
    if (group.some((x) => x.status === "APPROVED" || x.status === "PUBLISHED" || x.status === "PUBLISHING")) return true;
  }
  return false;
}

async function loadWeek(): Promise<void> {
  if (!state.brand) return;
  const { from, to } = weekRange(state.weekStart, tz());
  state.posts = await state.api.posts(state.brand.id, from, to);
  if (!state.posts.some((p) => p.id === state.selectedId)) {
    const preferred =
      state.posts.find((p) => !isAutoCollapsed(p) && p.status === "DRAFT") ??
      state.posts.find((p) => !isAutoCollapsed(p)) ??
      state.posts[0];
    state.selectedId = preferred?.id ?? null;
  }
  await selectPost(state.selectedId);
}

async function switchBrand(brandId: string, initialWeek?: string | null): Promise<void> {
  state.brandMenuOpen = false;
  state.lightbox = null;
  state.insights = null;
  state.radarRuns = [];
  state.radarRequests = [];
  state.radarRequestKey = null;
  state.customTopicOpen = false;
  state.webAnalytics = null;
  state.webConfigOpen = false;
  state.brand = await state.api.brand(brandId);
  await Promise.all([refreshBrands(), refreshInsightsSummary(), refreshRadar(), refreshWebSnapshot()]);
  rememberBrandUrl(state.brand.id);
  state.selectedId = null;
  state.weekStart = initialWeek ?? defaultWeekStart(state.brand.timezone);
  await loadWeek();

  // If the current week has 0 posts, check upcoming 2 weeks so switching projects lands straight on active drafts
  if (!initialWeek && state.posts.length === 0) {
    const summary = state.brands.find((x) => x.id === state.brand!.id);
    if (summary && summary.draft_count + summary.approved_count > 0) {
      for (const hop of [7, 14]) {
        const candidate = addDays(state.weekStart, hop);
        const { from, to } = weekRange(candidate, tz());
        const probe = await state.api.posts(state.brand.id, from, to);
        if (probe.length > 0) {
          state.weekStart = candidate;
          state.posts = probe;
          state.selectedId = probe[0]?.id ?? null;
          await selectPost(state.selectedId);
          break;
        }
      }
    }
  }
}

async function selectPost(id: string | null): Promise<void> {
  state.selectedId = id;
  state.lightbox = null;
  const p = selected();
  state.draft = p ? draftOf(p) : null;
  state.audit = p ? await state.api.audit(p.id).catch(() => []) : [];
}

function replacePost(p: Post): void {
  state.posts = state.posts.map((x) => (x.id === p.id ? p : x)).sort((a, b) => a.scheduled_at.localeCompare(b.scheduled_at) || a.id.localeCompare(b.id));
}

async function save(): Promise<void> {
  const p = selected();
  if (!p || !state.draft || !isDirty()) return;
  const wasApproved = p.status === "APPROVED";
  if (wasApproved && !window.confirm("This post is approved. Saving will void the approval and it will need re-approval. Continue?")) return;
  await run("Save", async () => {
    const orig = draftOf(p);
    const schedChanged = state.draft!.local_date !== orig.local_date || state.draft!.slot !== orig.slot;
    const updated = await state.api.patch(p.id, {
      segments: state.draft!.segments.map((s) => ({ ...s, text: normalizeNewlines(s.text) })),
      is_made_with_ai: state.draft!.is_made_with_ai,
      topic_tag: state.draft!.topic_tag,
      ...(schedChanged ? { local_date: state.draft!.local_date, slot: state.draft!.slot } : {}),
    });
    const newMonday = mondayOf(localParts(updated.scheduled_at).date);
    state.selectedId = updated.id;
    if (newMonday !== state.weekStart) {
      state.weekStart = newMonday;
      await loadWeek();
    } else {
      replacePost(updated);
      await selectPost(updated.id);
    }
    await refreshBrands();
    const lp = localParts(updated.scheduled_at);
    toast(
      wasApproved
        ? `Saved (${lp.weekday} ${lp.date} ${lp.time}) — approval voided, approve again`
        : schedChanged
          ? `Rescheduled to ${lp.weekday} ${lp.date} · ${lp.time}`
          : "Saved — new content hash issued",
    );
  });
}

async function approve(): Promise<void> {
  const p = selected();
  if (!p || isDirty()) return;
  const openSiblings = p.candidate_group ? siblingsOf(p).filter((x) => x.id !== p.id && x.status === "DRAFT").length : 0;
  await run("Approve", async () => {
    const updated = await state.api.approve(p.id, p.content_sha256);
    state.selectedId = updated.id;
    if (p.candidate_group) {
      await loadWeek();
    } else {
      replacePost(updated);
      await selectPost(updated.id);
    }
    await refreshBrands();
    toast(
      openSiblings > 0
        ? `Approved ${p.content_sha256.slice(0, 8)} for ${localParts(p.scheduled_at).time} — ${openSiblings} other option(s) auto-dismissed`
        : `Approved ${p.content_sha256.slice(0, 8)} — will publish at ${localParts(p.scheduled_at).time}`,
    );
  });
}

const PUBLISH_OUTCOME_LABEL: Record<string, string> = {
  PUBLISHED: "Published — read-back matches the approved text",
  RECONCILE_MISMATCH: "Published, but Threads shows different text (RECONCILE_MISMATCH) — check the live post",
  FAILED: "Publish failed",
  RETRY: "Temporary Threads error — the scheduler will retry within minutes",
  SKIPPED: "Already being published by the scheduler",
};

/** Human-only: release immediately through the same publisher gates as the schedule. */
async function publishNow(): Promise<void> {
  const p = selected();
  if (!p || isDirty() || (p.status !== "DRAFT" && p.status !== "APPROVED")) return;
  const handle = state.brand?.threads_username ?? state.brand?.display_name ?? "this account";
  if (!window.confirm(`Publish to @${handle} now? This skips the scheduled time.`)) return;
  state.publishNotice = null;
  state.publishing = { postId: p.id, handle, elapsedSec: 0 };
  const started = Date.now();
  const ticker = window.setInterval(() => {
    if (!state.publishing) return;
    const sec = Math.max(1, Math.floor((Date.now() - started) / 1000));
    state.publishing.elapsedSec = sec;
    const clock = document.querySelector<HTMLElement>(".pubbanner-clock");
    if (clock) clock.textContent = `Publishing to @${handle}… ${sec}s`;
    const btn = document.querySelector<HTMLButtonElement>("button.publishnow");
    if (btn) btn.textContent = `Publishing… ${sec}s`;
  }, 1000);
  try {
    await run("Publish now", async () => {
      const r = await state.api.publishNow(p.id, p.content_sha256);
      window.clearInterval(ticker);
      state.publishing = null;

      const label = PUBLISH_OUTCOME_LABEL[r.outcome.result] ?? r.outcome.result;
      const bad = r.outcome.result === "FAILED" || r.outcome.result === "RECONCILE_MISMATCH";
      const links = (r.post.published ?? [])
        .filter((x) => Boolean(x.permalink))
        .map((x) => ({
          label: `Open ${x.segment + 1}F on Threads ${x.match ? "✓" : "≠"}`,
          url: x.permalink as string,
        }));
      const title =
        r.outcome.result === "PUBLISHED"
          ? `Published live to @${handle} ✓`
          : r.outcome.result === "RECONCILE_MISMATCH"
            ? `Published to @${handle} — text mismatch detected`
            : `Publish to @${handle}: ${r.outcome.result}`;
      const detail = r.outcome.reason && bad ? `${label} (${r.outcome.reason})` : label;

      state.publishNotice = { kind: bad ? "err" : "ok", title, detail, links };
      state.selectedId = r.post.id;
      replacePost(r.post);
      // Surface the confirmation banner & toast immediately — don't wait for background refreshes.
      render();
      toast(r.outcome.result === "PUBLISHED" ? `${title} — ${detail}` : detail, bad ? "err" : "ok", 7500);
      try {
        window.scrollTo({ top: 0, behavior: "smooth" });
      } catch {
        // Ignore non-browser environments
      }

      // Refresh the exact target week once (handles Monday -> Sunday week boundary without double-fetch).
      const targetWeek = mondayOf(localParts(r.post.scheduled_at).date);
      if (targetWeek !== state.weekStart) state.weekStart = targetWeek;
      await Promise.all([loadWeek(), refreshBrands(), refreshInsightsSummary()]);
    });
  } finally {
    window.clearInterval(ticker);
    if (state.publishing) {
      state.publishing = null;
      render();
    }
  }
}

async function decidePolicy(decision: "accept" | "reject" | "ack"): Promise<void> {
  const b = state.brand;
  if (!b) return;
  const sha = decision === "ack" ? b.policy_sha256 : b.pending_policy_sha256;
  if (!sha) return;
  if (decision === "accept" && !window.confirm("Accept the proposed policy? It becomes the rulebook every approval and publish is checked against.")) return;
  if (!confirmDiscard()) return;
  await run("Policy decision", async () => {
    if (decision === "reject") await state.api.rejectPolicy(b.id, sha);
    else await state.api.ackPolicy(b.id, sha);
    state.brand = await state.api.brand(b.id);
    await refreshBrands();
    await loadWeek();
    toast(decision === "reject" ? "Proposal rejected — current policy unchanged" : decision === "accept" ? "Policy accepted — posts re-linted" : "Policy acknowledged — approvals unlocked");
  });
}

async function simple(action: "revoke" | "reopen"): Promise<void> {
  const p = selected();
  if (!p) return;
  await run(action === "revoke" ? "Revoke" : "Reopen", async () => {
    const updated = await state.api[action](p.id);
    replacePost(updated);
    await selectPost(updated.id);
    await refreshBrands();
    toast(action === "revoke" ? "Revoked — will not publish" : "Reopened as draft");
  });
}

// ---------------------------------------------------------------- formatting tools

/** Deterministic, human-triggered clean-ups. Nothing here runs without a click. */
function tidy(text: string): string {
  return text
    .replace(/\*\*([^*\n]+)\*\*/g, "$1")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

const LONG_PARAGRAPH = 120;

/** Split paragraphs over ~6 phone lines at sentence ends (。！？!?), giving each sentence group room to breathe. */
function breakLongParagraphs(text: string): string {
  return text
    .split("\n\n")
    .map((para) =>
      para
        .split("\n")
        .map((line) => (countThreadsChars(line) > LONG_PARAGRAPH ? line.replace(/([。！？!?][」』）)〕】"'”’]*)(?!\n|$)\s*/g, "$1\n\n").trim() : line))
        .join("\n"),
    )
    .join("\n\n");
}

function textareaRows(text: string): number {
  const wrapped = text.split("\n").reduce((n, line) => n + Math.max(1, Math.ceil(countThreadsChars(line) / 30)), 0);
  return Math.min(18, Math.max(4, wrapped + 1));
}

// ---------------------------------------------------------------- render: header & top-left project switcher

function renderBrandSwitcher(): HTMLElement {
  const b = state.brand;
  const list: BrandSummary[] =
    state.brands.length > 0
      ? state.brands
      : b
        ? [
            {
              id: b.id,
              display_name: b.display_name,
              timezone: b.timezone,
              threads_username: b.threads_username,
              connected: b.connected,
              policy_acked: b.policy_acked,
              has_pending_policy: Boolean(b.pending_policy_sha256),
              draft_count: state.posts.filter((x) => x.status === "DRAFT").length,
              approved_count: state.posts.filter((x) => x.status === "APPROVED").length,
            },
          ]
        : [];

  const trigger = h(
    "button",
    {
      type: "button",
      id: "brandSwitchBtn",
      class: `brandbtn ${state.brandMenuOpen ? "open" : ""}`,
      "aria-haspopup": "listbox",
      "aria-expanded": state.brandMenuOpen ? "true" : "false",
      title: "Switch project or Threads account",
      onclick: (e: Event) => {
        e.stopPropagation();
        state.brandMenuOpen = !state.brandMenuOpen;
        render();
      },
    },
    h("span", { class: "logo" }, "@"),
    b
      ? h(
          "span",
          { class: "brandbtn-text" },
          h("strong", null, b.display_name),
          h("span", { class: "muted small" }, b.threads_username ? `@${b.threads_username}` : "not connected"),
        )
      : h("strong", null, "threadsgate"),
    b && h("span", { class: `dot ${b.connected ? "on" : "off"}`, title: b.connected ? "Threads OAuth connected" : "Threads OAuth not connected" }),
    list.length > 1 && h("span", { class: "pill countpill" }, String(list.length)),
    h("span", { class: "chev", "aria-hidden": "true" }, "▾"),
    isDemo && h("span", { class: "pill demo" }, "DEMO"),
  );

  const menu =
    state.brandMenuOpen &&
    h(
      "div",
      {
        class: "brandmenu",
        role: "listbox",
        "aria-label": "Projects and social accounts",
        onclick: (e: Event) => e.stopPropagation(),
      },
      h("div", { class: "brandmenu-head" }, h("span", null, "Projects & Threads Accounts"), h("span", { class: "muted small" }, `${list.length} active`)),
      ...list.map((item) => {
        const active = item.id === b?.id;
        return h(
          "button",
          {
            type: "button",
            role: "option",
            "aria-selected": active ? "true" : "false",
            class: `brandopt ${active ? "active" : ""}`,
            onclick: () => {
              if (active) {
                state.brandMenuOpen = false;
                render();
                return;
              }
              if (!confirmDiscard()) return;
              void run(`Switch to ${item.display_name}`, () => switchBrand(item.id));
            },
          },
          h("span", { class: `dot ${item.connected ? "on" : "off"}` }),
          h(
            "span",
            { class: "brandopt-main" },
            h("strong", null, item.display_name),
            h("span", { class: "muted small" }, item.threads_username ? `@${item.threads_username}` : "Threads not connected"),
          ),
          h(
            "span",
            { class: "brandopt-badges" },
            item.draft_count > 0 && h("span", { class: "pill s-draft" }, `${item.draft_count} draft`),
            item.approved_count > 0 && h("span", { class: "pill s-approved" }, `${item.approved_count} sched`),
            (!item.policy_acked || item.has_pending_policy) && h("span", { class: "pill p1" }, "policy"),
            active && h("span", { class: "brandcheck", "aria-hidden": "true" }, "✓"),
          ),
        );
      }),
      h(
        "div",
        { class: "brandmenu-foot" },
        b &&
          !b.connected &&
          !isDemo &&
          h("a", { class: "brandlink", href: `/oauth/start?brand=${encodeURIComponent(b.id)}` }, `Connect ${b.display_name} Threads OAuth →`),
        h(
          "button",
          {
            type: "button",
            class: "ghost small",
            onclick: () =>
              void run("Refresh projects", async () => {
                await refreshBrands();
              }),
          },
          "↻ Refresh list",
        ),
      ),
    );

  return h("div", { class: "brandswitch" }, trigger, menu);
}

function renderHeader(): HTMLElement {
  const weekEnd = addDays(state.weekStart, 6);
  const fmt = (d: string) => new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", timeZone: "UTC" }).format(new Date(`${d}T12:00:00Z`));
  const move = (n: number) => () => {
    if (!confirmDiscard()) return;
    state.weekStart = addDays(state.weekStart, n * 7);
    void run("Load week", loadWeek);
  };
  const activeDrafts = state.brands.find((b) => b.id === state.brand?.id)?.draft_count ?? state.posts.filter((p) => p.status === "DRAFT").length;
  const radarTopicCount = state.radarRuns[0]?.topics.length ?? 0;
  const views30d = state.insights?.totals.views ?? 0;
  const modeTabs = h(
    "nav",
    { class: "modetabs", role: "tablist", "aria-label": "Control tower views" },
    ...(
      [
        ["queue", "Queue", activeDrafts > 0 ? String(activeDrafts) : null],
        ["radar", "Radar", radarTopicCount > 0 ? String(radarTopicCount) : null],
        ["analytics", "Analytics", views30d > 0 ? fmtMetric(views30d) : null],
      ] as [AppTab, string, string | null][]
    ).map(([tabId, label, badge]) =>
      h(
        "button",
        {
          type: "button",
          role: "tab",
          id: `tab-${tabId}`,
          "aria-selected": state.tab === tabId ? "true" : "false",
          class: `modetab ${state.tab === tabId ? "active" : ""}`,
          onclick: () => setTab(tabId),
        },
        h("span", null, label),
        badge && h("span", { class: "modetab-badge" }, badge),
      ),
    ),
  );
  return h(
    "header",
    { class: "topbar" },
    renderBrandSwitcher(),
    modeTabs,
    state.tab === "queue" &&
      h(
        "div",
        { class: "weeknav" },
        h("button", { class: "ghost navbtn", onclick: move(-1), "aria-label": "Previous week" }, "‹"),
        h("span", null, `${fmt(state.weekStart)} – ${fmt(weekEnd)}`),
        h("button", { class: "ghost navbtn", onclick: move(1), "aria-label": "Next week" }, "›"),
      ),
    h(
      "div",
      { class: "who" },
      state.tab === "queue" &&
        h(
          "button",
          {
            class: "ghost",
            onclick: () => {
              state.dark = !state.dark;
              render();
            },
            title: "Toggle preview theme",
          },
          state.dark ? "☀︎ Light preview" : "☾ Dark preview",
        ),
      h("span", { class: "muted" }, state.me),
    ),
  );
}

// ---------------------------------------------------------------- render: policy banner

const POLICY_LABEL: Record<string, string> = {
  display_name: "Display name",
  timezone: "Timezone",
  slots: "Posting slots",
  max_posts_per_day: "Max posts per day",
  primary_post_max_links: "Links allowed in 1F",
  reply_link_allowed_domains: "Allowed link domains (replies)",
  forbidden_link_domains: "Forbidden link domains",
  banned_terms: "Banned terms",
  require_ai_label: "Require AI label",
};

function fmtValue(v: unknown): string {
  if (Array.isArray(v)) return v.length ? v.join(", ") : "(none)";
  if (v === undefined || v === null || v === "") return "(unset)";
  return String(v);
}

function policyDiff(from: Record<string, unknown>, to: Record<string, unknown>): { key: string; from: string; to: string }[] {
  const keys = [...new Set([...Object.keys(from), ...Object.keys(to)])].filter((k) => k !== "brand_id");
  return keys.filter((k) => JSON.stringify(from[k]) !== JSON.stringify(to[k])).map((k) => ({ key: k, from: fmtValue(from[k]), to: fmtValue(to[k]) }));
}

function renderPolicyBanner(): HTMLElement | null {
  const b = state.brand;
  if (!b) return null;
  if (b.pending_policy && b.pending_policy_sha256) {
    const rows = policyDiff(b.policy as unknown as Record<string, unknown>, b.pending_policy as unknown as Record<string, unknown>);
    return h(
      "section",
      { class: "policybanner pending", role: "region", "aria-label": "Pending policy change" },
      h(
        "div",
        { class: "policyhead" },
        h("strong", null, "Policy change proposed by the maker agent"),
        h("span", { class: "muted small" }, "Not enforced until you accept. Lint and approvals still use the current policy."),
      ),
      h(
        "table",
        { class: "policydiff" },
        h("thead", null, h("tr", null, h("th", null, "Rule"), h("th", null, "Current"), h("th", null, "Proposed"))),
        h("tbody", null, ...rows.map((r) => h("tr", null, h("td", null, POLICY_LABEL[r.key] ?? r.key), h("td", { class: "from" }, r.from), h("td", { class: "to" }, r.to)))),
      ),
      h(
        "div",
        { class: "row" },
        h("code", { class: "sha", title: b.pending_policy_sha256 }, `sha256 ${b.pending_policy_sha256.slice(0, 12)}…`),
        h("button", { class: "ghost", onclick: () => void decidePolicy("reject"), disabled: state.busy }, "Reject change"),
        h("button", { class: "primary", onclick: () => void decidePolicy("accept"), disabled: state.busy }, "Accept change"),
      ),
    );
  }
  if (!b.policy_acked) {
    const rows = Object.entries(b.policy).filter(([k]) => k !== "brand_id");
    return h(
      "section",
      { class: "policybanner unacked", role: "region", "aria-label": "Policy acknowledgement required" },
      h(
        "div",
        { class: "policyhead" },
        h("strong", null, "Acknowledge this brand's policy before approving posts"),
        h("span", { class: "muted small" }, "Registered by the maker agent. Every approval and publish is checked against these rules."),
      ),
      h("table", { class: "policydiff" }, h("tbody", null, ...rows.map(([k, v]) => h("tr", null, h("td", null, POLICY_LABEL[k] ?? k), h("td", { class: "to" }, fmtValue(v)))))),
      h(
        "div",
        { class: "row" },
        h("code", { class: "sha", title: b.policy_sha256 }, `sha256 ${b.policy_sha256.slice(0, 12)}…`),
        h("button", { class: "primary", onclick: () => void decidePolicy("ack"), disabled: state.busy }, "Acknowledge policy"),
      ),
    );
  }
  return null;
}

// ---------------------------------------------------------------- render: queue & insights helpers

function fmtMetric(n: number | null | undefined): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return "—";
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(Math.round(n));
}

function fmtCompactInsights(ins: PostInsights | null | undefined): string | null {
  if (!ins) return null;
  const parts: string[] = [];
  if (ins.views !== null) parts.push(`${fmtMetric(ins.views)} views`);
  if (ins.replies !== null && (ins.replies > 0 || parts.length > 0)) parts.push(`${fmtMetric(ins.replies)} replies`);
  else if (ins.likes !== null) parts.push(`${fmtMetric(ins.likes)} likes`);
  return parts.length > 0 ? parts.join(" · ") : null;
}

function renderInsightsDrawer(): HTMLElement | null {
  const s = state.insights;
  const b = state.brand;
  if (!b) return null;
  if (!s && !b.connected) return null;
  const views = s?.totals.views ?? 0;
  const replies = s?.totals.replies ?? 0;
  const likes = s?.totals.likes ?? 0;
  const amp = (s?.totals.reposts ?? 0) + (s?.totals.quotes ?? 0) + (s?.totals.shares ?? 0);
  const label =
    s && s.synced_posts > 0
      ? `30d Insights · ${fmtMetric(views)} views · ${fmtMetric(replies)} replies`
      : `30d Insights${s && s.published_posts > 0 ? ` (${s.published_posts} live)` : ""}`;
  return h(
    "details",
    { class: "insdrawer" },
    h("summary", null, h("span", null, label), h("span", { "aria-hidden": "true" }, "▾")),
    h(
      "div",
      { class: "insdrawer-body" },
      h(
        "div",
        { class: "instotals" },
        h("div", { class: "insstat" }, h("span", { class: "insval" }, fmtMetric(views)), h("span", { class: "inslbl" }, "Views")),
        h("div", { class: "insstat" }, h("span", { class: "insval" }, fmtMetric(likes)), h("span", { class: "inslbl" }, "Likes")),
        h("div", { class: "insstat" }, h("span", { class: "insval" }, fmtMetric(replies)), h("span", { class: "inslbl" }, "Replies")),
        h("div", { class: "insstat" }, h("span", { class: "insval" }, fmtMetric(amp)), h("span", { class: "inslbl" }, "Reposts / Shares")),
      ),
      s && s.top_hooks.length > 0
        ? h(
            "div",
            { class: "instop" },
            h("span", { class: "inslbl" }, "Top hooks (30d · feeds ThreadsRadar)"),
            ...s.top_hooks.slice(0, 5).map((item, idx) =>
              h(
                "button",
                {
                  type: "button",
                  class: "instop-item",
                  onclick: () => {
                    if (!confirmDiscard()) return;
                    if (!item.post_id) {
                      setTab("analytics");
                      return;
                    }
                    const targetId = item.post_id;
                    const targetWeek = mondayOf(localParts(item.scheduled_at).date);
                    void run("Open top hook", async () => {
                      if (targetWeek !== state.weekStart) {
                        state.weekStart = targetWeek;
                        state.selectedId = targetId;
                        await loadWeek();
                      } else {
                        await selectPost(targetId);
                      }
                    });
                  },
                },
                h("span", { class: "instop-hook" }, `#${idx + 1} ${item.hook || "(post)"}`),
                h(
                  "span",
                  { class: "instop-meta" },
                  h("span", null, `${fmtMetric(item.metrics.views)} views`),
                  h("span", null, `· ${fmtMetric(item.metrics.likes)} likes`),
                  h("span", null, `· ${fmtMetric(item.metrics.replies)} replies`),
                  item.source === "native" && h("span", null, "· native"),
                  item.topic_tag && h("span", null, `· #${item.topic_tag}`),
                ),
              ),
            ),
          )
        : h("span", { class: "muted small" }, s && s.published_posts > 0 ? "Tap Sync to pull official Threads metrics." : "No published posts in the last 30 days."),
      h(
        "button",
        {
          type: "button",
          class: "ghost insbtn",
          disabled: state.busy || !b.connected,
          title: b.connected ? "Fetch latest official Threads Insights for recent published posts" : "Connect Threads first",
          onclick: () => void refreshBrandMetrics(),
        },
        "↻ Sync 30d metrics",
      ),
    ),
  );
}

function counts(lint: LintFinding[]): { p0: number; p1: number } {
  return { p0: lint.filter((f) => f.severity === "P0").length, p1: lint.filter((f) => f.severity === "P1").length };
}

function renderQueueItem(p: Post, badge?: string): HTMLElement {
  const c = counts(p.lint);
  const firstLine = (p.segments[0]?.text ?? "").split("\n").find((l) => l.trim()) ?? "(empty)";
  const insBadge = p.status === "PUBLISHED" || p.status === "RECONCILE_MISMATCH" ? fmtCompactInsights(p.insights) : null;
  return h(
    "button",
    {
      class: `qitem ${p.id === state.selectedId ? "active" : ""}`,
      onclick: () => {
        if (p.id === state.selectedId || !confirmDiscard()) return;
        void run("Open post", () => selectPost(p.id));
      },
    },
    badge ? h("span", { class: "qtime" }, h("span", { class: "candopt-badge" }, badge)) : h("span", { class: "qtime" }, localParts(p.scheduled_at).time),
    h("span", { class: "qtext" }, firstLine),
    h(
      "span",
      { class: "qmeta" },
      h("span", { class: `pill s-${p.status.toLowerCase()}` }, STATUS_LABEL[p.status] ?? p.status),
      insBadge && h("span", { class: "pill ins" }, insBadge),
      isStaleDraft(p) && h("span", { class: "pill" }, "past slot"),
      c.p0 > 0 && h("span", { class: "pill p0" }, `P0 ×${c.p0}`),
      c.p1 > 0 && h("span", { class: "pill p1" }, `P1 ×${c.p1}`),
      p.segments.length > 1 && h("span", { class: "muted small" }, `${p.segments.length} parts`),
    ),
  );
}

function renderQueue(): HTMLElement {
  const activePosts = state.posts.filter((p) => !isAutoCollapsed(p));
  const collapsedPosts = state.posts.filter((p) => isAutoCollapsed(p));
  const byDay = new Map<string, Post[]>();
  for (const p of activePosts) {
    const d = localParts(p.scheduled_at).date;
    byDay.set(d, [...(byDay.get(d) ?? []), p]);
  }
  const total = activePosts.length;
  const approved = state.posts.filter((p) => p.status === "APPROVED" || p.status === "PUBLISHED").length;
  const list = h(
    "nav",
    { class: "queue", "aria-label": "Week queue" },
    h("div", { class: "queuehead" }, h("strong", null, "This week"), h("span", { class: "muted" }, `${approved} approved · ${total} active`)),
  );
  if (state.posts.length === 0) append(list, [h("p", { class: "empty" }, "No posts scheduled for this week.")]);
  else if (total === 0) append(list, [h("p", { class: "empty" }, "All posts this week are in past/dismissed drafts below.")]);

  for (const [day, posts] of byDay) {
    append(list, [h("div", { class: "day" }, dayLabel(day))]);
    const renderedGroups = new Set<string>();
    for (const p of posts) {
      const allGroup = p.candidate_group ? siblingsOf(p) : [p];
      if (p.candidate_group && allGroup.length >= 2) {
        if (renderedGroups.has(p.candidate_group)) continue;
        renderedGroups.add(p.candidate_group);
        const visibleInDay = posts.filter((x) => x.candidate_group === p.candidate_group);
        const decided = allGroup.some((x) => x.status === "APPROVED" || x.status === "PUBLISHED" || x.status === "PUBLISHING");
        append(list, [
          h(
            "div",
            { class: "candgroup", role: "group", "aria-label": `Pick 1 of ${allGroup.length}` },
            h(
              "div",
              { class: "candgroup-head" },
              h("span", null, `${localParts(p.scheduled_at).time} · Pick 1 of ${allGroup.length}`),
              h("span", { class: `pill ${decided ? "s-approved" : "s-draft"}` }, decided ? "1 picked" : `${visibleInDay.length} options`),
            ),
            ...visibleInDay.map((item) => {
              const idx = allGroup.findIndex((g) => g.id === item.id);
              return renderQueueItem(item, optionLetter(idx >= 0 ? idx : 0));
            }),
          ),
        ]);
      } else {
        append(list, [renderQueueItem(p)]);
      }
    }
  }

  if (collapsedPosts.length > 0) {
    const selectedInside = collapsedPosts.some((p) => p.id === state.selectedId);
    append(list, [
      h(
        "details",
        { class: "collapsedq", ...(selectedInside ? { open: true } : {}) },
        h("summary", null, h("span", null, `Past / dismissed drafts (${collapsedPosts.length})`), h("span", { "aria-hidden": "true" }, "▾")),
        ...collapsedPosts.map((p) => {
          const allGroup = p.candidate_group ? siblingsOf(p) : [p];
          const idx = p.candidate_group && allGroup.length >= 2 ? allGroup.findIndex((g) => g.id === p.id) : -1;
          return renderQueueItem(p, idx >= 0 ? optionLetter(idx) : undefined);
        }),
      ),
    ]);
  }
  append(list, [renderInsightsDrawer()]);
  return list;
}

// ---------------------------------------------------------------- render: Threads preview & phone-fit lightbox

function richText(text: string): HTMLElement {
  const el = h("div", { class: "ttext" });
  let pos = 0;
  for (const r of linkRanges(text)) {
    if (r.start > pos) append(el, [text.slice(pos, r.start)]);
    append(el, [h("span", { class: "tlink" }, text.slice(r.start, r.end))]);
    pos = r.end;
  }
  if (pos < text.length) append(el, [text.slice(pos)]);
  return el;
}

function openLightbox(segIndex: number, mediaIndex: number): void {
  state.lightbox = { segIndex, mediaIndex };
  render();
}

function stepLightbox(delta: number): void {
  const lb = state.lightbox;
  const d = state.draft;
  if (!lb || !d) return;
  const media = d.segments[lb.segIndex]?.media ?? [];
  if (media.length <= 1) return;
  lb.mediaIndex = (lb.mediaIndex + delta + media.length) % media.length;
  render();
}

function renderLightbox(): HTMLElement | null {
  const lb = state.lightbox;
  const p = selected();
  const d = state.draft;
  if (!lb || !p || !d) return null;
  const seg = d.segments[lb.segIndex];
  const media = seg?.media ?? [];
  const item = media[lb.mediaIndex];
  if (!item) return null;

  const editable = EDITABLE.has(p.status);
  let touchStartX = 0;

  return h(
    "div",
    {
      class: "lightbox",
      role: "dialog",
      "aria-modal": "true",
      "aria-label": "Full-screen mobile photo preview",
      onclick: () => {
        state.lightbox = null;
        render();
      },
      ontouchstart: (e: TouchEvent) => {
        touchStartX = e.changedTouches[0]?.clientX ?? 0;
      },
      ontouchend: (e: TouchEvent) => {
        const dx = (e.changedTouches[0]?.clientX ?? 0) - touchStartX;
        if (Math.abs(dx) > 42 && media.length > 1) {
          stepLightbox(dx < 0 ? 1 : -1);
        }
      },
    },
    h(
      "div",
      {
        class: "lbtop",
        onclick: (e: Event) => e.stopPropagation(),
      },
      h("span", { class: "lbcount" }, `${lb.mediaIndex + 1} / ${media.length}`),
      h(
        "span",
        { class: `lbshield ${d.is_made_with_ai ? "warn" : "ok"}` },
        d.is_made_with_ai ? "AI Label: ON" : "✓ 0% C2PA/EXIF · AI Label OFF",
      ),
      editable &&
        h(
          "button",
          {
            type: "button",
            class: "lbbtn",
            disabled: state.busy,
            title: "Resample to 1080px mobile viewport & rebuild clean JPEG pixels (same as cell-phone screenshot)",
            onclick: () => void rebakeScreencap(lb.segIndex, lb.mediaIndex),
          },
          "📱 Screen-Cap Bake",
        ),
      h(
        "button",
        {
          type: "button",
          class: "lbclose",
          "aria-label": "Close photo preview",
          onclick: () => {
            state.lightbox = null;
            render();
          },
        },
        "✕",
      ),
    ),
    h(
      "div",
      { class: "lbstage" },
      media.length > 1 &&
        h(
          "button",
          {
            type: "button",
            class: "lbnav prev",
            "aria-label": "Previous slide",
            onclick: (e: Event) => {
              e.stopPropagation();
              stepLightbox(-1);
            },
          },
          "‹",
        ),
      h("img", {
        class: "lbimg",
        src: state.api.mediaUrl(item),
        alt: item.alt_text ?? `Slide ${lb.mediaIndex + 1}`,
        onclick: (e: Event) => e.stopPropagation(),
      }),
      media.length > 1 &&
        h(
          "button",
          {
            type: "button",
            class: "lbnav next",
            "aria-label": "Next slide",
            onclick: (e: Event) => {
              e.stopPropagation();
              stepLightbox(1);
            },
          },
          "›",
        ),
    ),
    item.alt_text &&
      h(
        "div",
        {
          class: "lbfoot",
          onclick: (e: Event) => e.stopPropagation(),
        },
        item.alt_text,
      ),
  );
}

function renderCandidateSwitcher(p: Post): HTMLElement | null {
  if (!p.candidate_group) return null;
  const group = siblingsOf(p);
  if (group.length < 2) return null;
  const openCount = group.filter((x) => x.status === "DRAFT").length;
  const winner = group.find((x) => x.status === "APPROVED" || x.status === "PUBLISHED" || x.status === "PUBLISHING");
  return h(
    "div",
    { class: "candbar", role: "region", "aria-label": `Pick 1 of ${group.length} candidates` },
    h(
      "div",
      { class: "candbar-head" },
      h("strong", null, `Pick 1 of ${group.length} · ${localParts(p.scheduled_at).time}`),
      h("span", { class: "muted" }, winner ? "Winner picked · siblings dismissed" : `${openCount} draft option(s)`),
    ),
    h(
      "div",
      { class: "candbar-grid" },
      ...group.map((item, idx) => {
        const active = item.id === p.id;
        const firstLine = (item.segments[0]?.text ?? "").split("\n").find((l) => l.trim()) ?? "(empty)";
        return h(
          "button",
          {
            type: "button",
            class: `candcard ${active ? "active" : ""}`,
            "aria-pressed": active ? "true" : "false",
            onclick: () => {
              if (active || !confirmDiscard()) return;
              void run(`Option ${optionLetter(idx)}`, () => selectPost(item.id));
            },
          },
          h(
            "span",
            { class: "candcard-top" },
            h("span", null, `Option ${optionLetter(idx)}`),
            h("span", { class: `pill s-${item.status.toLowerCase()}` }, STATUS_LABEL[item.status] ?? item.status),
          ),
          h("span", { class: "candcard-snip muted" }, item.topic_tag ? `#${item.topic_tag} · ${firstLine}` : firstLine),
        );
      }),
    ),
  );
}

function renderPreview(): HTMLElement {
  const p = selected();
  const d = state.draft;
  const phone = h("div", { class: `phone ${state.dark ? "dark" : ""}` });
  const screen = h(
    "div",
    { class: "screen" },
    h("div", { class: "statusbar" }, h("span", null, "9:41"), h("span", null, "▮▮▮ ◔")),
    h("div", { class: "tnav" }, h("span", { class: "back" }, "‹"), h("strong", null, "Thread"), h("span", null, "")),
  );
  phone.appendChild(screen);
  if (!p || !d) {
    append(screen, [h("p", { class: "empty" }, "Select a post")]);
    return h("section", { class: "stage" }, phone);
  }
  const username = state.brand?.threads_username ?? state.brand?.id ?? "brand";
  const when = localParts(draftScheduledIso(d) ?? p.scheduled_at);
  const feed = h("div", { class: "feed" });
  d.segments.forEach((seg, i) => {
    const last = i === d.segments.length - 1;
    const totalMedia = seg.media.length;
    const media =
      totalMedia === 0
        ? null
        : h(
            "div",
            { class: `tmedia ${totalMedia > 1 ? "carousel" : "single"}` },
            ...seg.media.map((m, j) =>
              h(
                "button",
                {
                  type: "button",
                  class: "timgbtn",
                  "aria-label": `Expand photo ${j + 1} of ${totalMedia} to screen size`,
                  title: "Tap to expand to full phone screen size",
                  onclick: () => openLightbox(i, j),
                },
                h("img", { src: state.api.mediaUrl(m), alt: m.alt_text ?? "", loading: "lazy" }),
                h("span", { class: "tzoombadge", "aria-hidden": "true" }, totalMedia > 1 ? `${j + 1}/${totalMedia} ⤢` : "⤢ Fit"),
              ),
            ),
          );
    append(feed, [
      h(
        "article",
        { class: "tpost" },
        h("div", { class: "tleft" }, h("div", { class: "avatar" }, username.slice(0, 1).toUpperCase()), !last && h("div", { class: "tline" })),
        h(
          "div",
          { class: "tbody" },
          h(
            "div",
            { class: "thead" },
            h("strong", null, username),
            i === 0 && d.topic_tag && h("span", { class: "ttopic" }, `› ${d.topic_tag}`),
            h("span", { class: "ttime" }, i === 0 ? `${when.weekday} ${when.time}` : "now"),
            h("span", { class: "tmore" }, icon("more", 18)),
          ),
          seg.text.length > 0 && richText(seg.text),
          media,
          h("div", { class: "tactions" }, icon("heart"), icon("comment"), icon("repost"), icon("share")),
          i === 0 && d.is_made_with_ai && h("div", { class: "tai" }, "AI info"),
        ),
      ),
    ]);
  });
  screen.appendChild(feed);
  return h(
    "section",
    { class: "stage" },
    renderCandidateSwitcher(p),
    phone,
    h("p", { class: "muted small center" }, "Tap any photo to inspect at full phone screen size. Exact text rendering is verified by post-publish read-back."),
  );
}

// ---------------------------------------------------------------- render: editor panel

function renderPostInsightsCard(p: Post): HTMLElement {
  const ins = p.insights;
  const views = ins?.views ?? null;
  const likes = ins?.likes ?? null;
  const replies = ins?.replies ?? null;
  const reposts = ins?.reposts ?? null;
  const quotes = ins?.quotes ?? null;
  const shares = ins?.shares ?? null;
  const engagements = (likes ?? 0) + (replies ?? 0) + (reposts ?? 0) + (quotes ?? 0) + (shares ?? 0);
  const engRate = views && views > 0 ? `${((engagements / views) * 100).toFixed(1)}% eng.` : null;
  const syncedLabel = ins?.fetched_at
    ? `Synced ${new Date(ins.fetched_at).toLocaleString("en-GB", { timeZone: tz(), day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}`
    : "Not synced yet · auto-syncs every 6h";

  const stat = (val: number | null, label: string) =>
    h("div", { class: "insstat" }, h("span", { class: "insval" }, fmtMetric(val)), h("span", { class: "inslbl" }, label));

  return h(
    "div",
    { class: "insbox", role: "region", "aria-label": "Threads Insights" },
    h(
      "div",
      { class: "inshead" },
      h("div", { class: "inshead-title" }, h("strong", null, "Threads Insights"), h("span", { class: "muted small" }, syncedLabel)),
      h(
        "button",
        {
          type: "button",
          class: "ghost insbtn",
          disabled: state.busy || !state.brand?.connected,
          title: "Fetch latest views, likes, replies, reposts, quotes, and shares from Meta Threads API",
          onclick: () => void refreshPostMetrics(p.id),
        },
        "↻ Refresh",
      ),
    ),
    h(
      "div",
      { class: "insgrid" },
      stat(views, "Views"),
      stat(likes, "Likes"),
      stat(replies, "Replies"),
      stat(reposts, "Reposts"),
      stat(quotes, "Quotes"),
      stat(shares, "Shares"),
    ),
    ins?.error === "MISSING_INSIGHTS_SCOPE"
      ? h(
          "div",
          { class: "note warn" },
          "Missing Meta `threads_manage_insights` permission. ",
          !isDemo && state.brand && h("a", { href: `/oauth/start?brand=${encodeURIComponent(state.brand.id)}` }, "Reconnect Threads OAuth →"),
        )
      : ins?.error
        ? h("div", { class: "note warn" }, `Insights API note: ${ins.error}`)
        : null,
    h(
      "div",
      { class: "insfoot" },
      h("span", null, engRate ? `${engRate} · ${fmtMetric(engagements)} total engagements` : "Official Meta Threads Graph API"),
      ins?.media_id && h("code", { class: "sha" }, `id ${ins.media_id.slice(-8)}`),
    ),
  );
}

function renderEditor(): HTMLElement {
  const p = selected();
  const d = state.draft;
  const panel = h("section", { class: "panel" });
  if (!p || !d || !state.brand) return panel;

  const editable = EDITABLE.has(p.status);
  const liveLint = lintSegments(d.segments, state.brand.policy, { isMadeWithAi: d.is_made_with_ai });
  const dirty = isDirty();
  const previewIso = draftScheduledIso(d) ?? p.scheduled_at;
  const previewParts = localParts(previewIso);
  const inPast = Date.parse(previewIso) <= Date.now();
  const group = p.candidate_group ? siblingsOf(p) : [p];
  const groupIdx = group.length >= 2 ? group.findIndex((x) => x.id === p.id) : -1;

  // Header
  append(panel, [
    h(
      "div",
      { class: "panelhead" },
      h("span", { class: `pill s-${p.status.toLowerCase()}` }, STATUS_LABEL[p.status] ?? p.status),
      groupIdx >= 0 && h("span", { class: "pill s-draft" }, `Option ${optionLetter(groupIdx)} of ${group.length}`),
      h("strong", { id: "schedlabel" }, `${previewParts.weekday} ${previewParts.date} · ${previewParts.time}`),
      h("span", { class: "muted small" }, tz()),
      inPast && editable && h("span", { class: "pill p0" }, "Past time"),
    ),
  ]);
  if (p.status === "PUBLISHED" || p.status === "RECONCILE_MISMATCH") {
    append(panel, [renderPostInsightsCard(p)]);
  }
  if (editable) {
    append(panel, [
      h(
        "div",
        { class: "schedbox", role: "group", "aria-label": "Publish schedule" },
        h(
          "div",
          { class: "schedrow" },
          h("input", {
            type: "date",
            value: d.local_date,
            "aria-label": "Publish date",
            onchange: (e: Event) => {
              d.local_date = (e.target as HTMLInputElement).value;
              render();
            },
          }),
          h("input", {
            type: "time",
            step: "60",
            value: d.slot,
            "aria-label": "Publish time",
            onchange: (e: Event) => {
              d.slot = (e.target as HTMLInputElement).value.slice(0, 5);
              render();
            },
          }),
          h("span", { class: "worldclock", title: "Equivalent local times in London and New York" }, worldClocks(previewIso)),
        ),
        state.brand.policy.slots.length > 0 &&
          h(
            "div",
            { class: "schedslots" },
            h("span", { class: "muted small" }, "Preset slots:"),
            ...state.brand.policy.slots.map((slot) =>
              h(
                "button",
                {
                  type: "button",
                  class: `slotbtn ${d.slot === slot ? "active" : "ghost"}`,
                  onclick: () => {
                    d.slot = slot;
                    render();
                  },
                },
                slot,
              ),
            ),
          ),
      ),
    ]);
  }
  if (p.reviewer_note) {
    append(panel, [
      h(
        "div",
        { class: "revnote" },
        h("div", { class: "revnote-head" }, "Reviewer brief · source & calculation check (not published)"),
        h("div", { class: "revnote-body" }, p.reviewer_note),
      ),
    ]);
  }
  if (p.status === "APPROVED" && editable) {
    append(panel, [h("div", { class: "note warn" }, "Approved. Any edit or schedule change you save voids the approval.")]);
  }
  if (p.last_error) append(panel, [h("div", { class: "note err" }, p.last_error)]);

  // Segments
  d.segments.forEach((seg, i) => {
    const chars = countThreadsChars(seg.text);
    const segLint = liveLint.filter((f) => f.segment === i);
    const ta = h("textarea", {
      class: "seg",
      value: seg.text,
      rows: textareaRows(seg.text),
      readOnly: !editable,
      spellcheck: false,
      "aria-label": `Segment ${i + 1} text`,
      oninput: (e: Event) => {
        seg.text = (e.target as HTMLTextAreaElement).value;
        renderLive();
      },
    });
    append(panel, [
      h(
        "div",
        { class: "segbox" },
        h(
          "div",
          { class: "seghead" },
          h("strong", null, i === 0 ? "1F · main post" : `${i + 1}F · reply`),
          h("span", { class: `count ${chars > THREADS_MAX_CHARS ? "over" : chars > THREADS_MAX_CHARS * 0.9 ? "near" : ""}`, dataset: { seg: String(i) } }, `${chars}/${THREADS_MAX_CHARS}`),
        ),
        ta,
        seg.media.length > 0 &&
          h(
            "div",
            { class: "mediabar" },
            h(
              "div",
              { class: "mediabar-meta" },
              h("span", { class: "pill s-approved" }, "✓ 0% C2PA/EXIF"),
              h("span", { class: "muted small" }, `${seg.media.length} photo(s) · tap preview to fit screen`),
            ),
            editable &&
              h(
                "button",
                {
                  type: "button",
                  class: "ghost small screencap-btn",
                  disabled: state.busy,
                  title: "Re-render all photos in this segment at 1080px mobile viewport width with fresh clean JPEG pixels (replaces manual phone screen-capping)",
                  onclick: () => void rebakeScreencap(i),
                },
                "📱 Screen-Cap Re-bake",
              ),
          ),
        editable &&
          h(
            "div",
            { class: "segtools" },
            h(
              "button",
              {
                class: "ghost small",
                onclick: () => {
                  seg.text = tidy(seg.text);
                  render();
                },
                title: "Remove ** markers, trailing spaces, 3+ blank lines, edge whitespace",
              },
              "Tidy spacing",
            ),
            h(
              "button",
              {
                class: "ghost small",
                onclick: () => {
                  seg.text = breakLongParagraphs(seg.text);
                  render();
                },
                title: "Insert a blank line after 。！？ inside lines longer than 120 characters",
              },
              "Break long paragraphs",
            ),
            segLint.length === 0 && h("span", { class: "okmark" }, "✓ clean"),
          ),
      ),
    ]);
  });

  // Options
  append(panel, [
    h(
      "div",
      { class: "opts" },
      h(
        "label",
        null,
        h("input", {
          type: "checkbox",
          checked: d.is_made_with_ai,
          disabled: !editable,
          onchange: (e: Event) => {
            d.is_made_with_ai = (e.target as HTMLInputElement).checked;
            render();
          },
        }),
        " Send Meta AI label (keep OFF unless policy requires)",
      ),
      h(
        "label",
        null,
        "Topic ",
        h("input", {
          type: "text",
          value: d.topic_tag ?? "",
          maxLength: 50,
          placeholder: "none",
          readOnly: !editable,
          oninput: (e: Event) => {
            const v = (e.target as HTMLInputElement).value;
            d.topic_tag = v === "" ? null : v;
            renderLive();
          },
        }),
      ),
    ),
  ]);

  // Lint
  const lintBox = h("div", { class: "lint", id: "lintbox" });
  fillLint(lintBox, liveLint);
  append(panel, [lintBox]);

  // Decision bar
  append(panel, [renderDecision(p, dirty, liveLint)]);

  // Audit
  if (state.audit.length > 0) {
    append(panel, [
      h(
        "details",
        { class: "audit" },
        h("summary", null, `Audit trail (${state.audit.length})`),
        h(
          "ol",
          null,
          ...state.audit
            .slice()
            .reverse()
            .map((a) =>
              h(
                "li",
                null,
                h("code", null, a.action),
                ` · ${a.actor} · ${new Date(a.at).toLocaleString("en-GB", { timeZone: tz() })}`,
                a.content_sha256 && h("span", { class: "muted" }, ` · ${a.content_sha256.slice(0, 8)}`),
              ),
            ),
        ),
      ),
    ]);
  }
  return panel;
}

function fillLint(box: HTMLElement, findings: LintFinding[]): void {
  clear(box);
  if (findings.length === 0) {
    append(box, [h("div", { class: "lintok" }, "✓ No lint findings")]);
    return;
  }
  for (const f of findings.slice().sort((a, b) => a.severity.localeCompare(b.severity))) {
    append(box, [h("div", { class: `lintrow ${f.severity.toLowerCase()}` }, h("span", { class: `pill ${f.severity.toLowerCase()}` }, f.severity), h("span", null, f.message))]);
  }
}

function renderDecision(p: Post, dirty: boolean, liveLint: LintFinding[]): HTMLElement {
  const bar = h("div", { class: "decision", id: "decision" });
  const blocking = hasBlocking(liveLint);
  const unacked = state.brand ? !state.brand.policy_acked : false;
  if (dirty) {
    append(bar, [
      h("div", { class: "muted small" }, "Unsaved edits. Save to issue a new content hash, then approve."),
      h(
        "div",
        { class: "row" },
        h(
          "button",
          {
            class: "ghost",
            onclick: () => {
              state.draft = draftOf(p);
              render();
            },
          },
          "Discard",
        ),
        h("button", { class: "primary", onclick: () => void save(), disabled: state.busy }, "Save  ⌘S"),
      ),
    ]);
    return bar;
  }
  const sha = h("code", { class: "sha", title: p.content_sha256 }, `sha256 ${p.content_sha256.slice(0, 12)}…`);
  const connected = state.brand?.connected ?? false;
  const openSibs = p.candidate_group ? siblingsOf(p).filter((x) => x.id !== p.id && x.status === "DRAFT").length : 0;
  const isPublishingThis = state.publishing?.postId === p.id;
  const publishNowBtn = (extraBlock: boolean, why: string) =>
    h(
      "button",
      {
        class: "publishnow",
        onclick: () => void publishNow(),
        disabled: extraBlock || !connected || state.busy,
        title: !connected ? "Connect this brand to Threads first" : extraBlock ? why : "Publish immediately instead of waiting for the scheduled slot",
      },
      isPublishingThis ? `Publishing… ${state.publishing?.elapsedSec ?? 0}s` : "Publish now",
    );
  switch (p.status) {
    case "DRAFT":
      append(bar, [
        h(
          "div",
          { class: "muted small" },
          openSibs > 0
            ? `Approving locks these exact bytes and auto-dismisses ${openSibs} other option(s): `
            : "You are approving exactly the bytes shown in the preview: ",
          sha,
        ),
        h(
          "div",
          { class: "row" },
          h("button", { class: "ghost", onclick: () => void simple("revoke"), disabled: state.busy }, "Reject"),
          publishNowBtn(blocking || unacked, unacked ? "Acknowledge the brand policy first" : "Fix P0 findings first"),
          h(
            "button",
            {
              class: "primary approve",
              onclick: () => void approve(),
              disabled: blocking || unacked || state.busy,
              title: unacked ? "Acknowledge the brand policy first" : blocking ? "Fix P0 findings first" : "",
            },
            unacked ? "Acknowledge policy first" : blocking ? "Fix P0 to approve" : openSibs > 0 ? `Approve & dismiss other ${openSibs}` : "Approve exactly this",
          ),
        ),
      ]);
      break;
    case "APPROVED":
      append(bar, [
        h("div", { class: "muted small" }, `Approved by ${p.approved_by ?? "?"} · `, sha),
        h(
          "div",
          { class: "row" },
          h("button", { class: "danger", onclick: () => void simple("revoke"), disabled: state.busy }, "Revoke approval"),
          publishNowBtn(false, ""),
        ),
      ]);
      break;
    case "REVOKED":
    case "FAILED":
      append(bar, [
        h("div", { class: "muted small" }, p.status === "FAILED" ? "Publishing failed. Reopen to review and approve again." : "Rejected. Reopen to bring it back as a draft."),
        h("div", { class: "row" }, h("button", { class: "ghost", onclick: () => void simple("reopen"), disabled: state.busy }, "Reopen as draft")),
      ]);
      break;
    default:
      append(bar, [
        h("div", { class: "muted small" }, `${STATUS_LABEL[p.status]} · read-only · `, sha),
        ...p.published.filter((x) => x.permalink).map((x) => h("a", { href: x.permalink!, target: "_blank", rel: "noopener" }, `Open ${x.segment + 1}F on Threads ${x.match ? "✓" : "≠"}`)),
      ]);
  }
  return bar;
}

// ---------------------------------------------------------------- render orchestration

/** Lightweight refresh while typing: keeps textarea focus/caret, updates preview, counters, lint, decision. */
function renderLive(): void {
  const p = selected();
  if (!p || !state.draft || !state.brand) return;
  const stage = document.querySelector(".stage");
  stage?.replaceWith(renderPreview());
  const liveLint = lintSegments(state.draft.segments, state.brand.policy, { isMadeWithAi: state.draft.is_made_with_ai });
  state.draft.segments.forEach((s, i) => {
    const c = document.querySelector<HTMLElement>(`.count[data-seg="${i}"]`);
    if (!c) return;
    const n = countThreadsChars(s.text);
    c.textContent = `${n}/${THREADS_MAX_CHARS}`;
    c.className = `count ${n > THREADS_MAX_CHARS ? "over" : n > THREADS_MAX_CHARS * 0.9 ? "near" : ""}`;
  });
  const lintBox = document.getElementById("lintbox");
  if (lintBox) fillLint(lintBox, liveLint);
  document.getElementById("decision")?.replaceWith(renderDecision(p, isDirty(), liveLint));
}

function renderPublishBanner(): HTMLElement | null {
  if (state.publishing) {
    const { handle, elapsedSec } = state.publishing;
    return h(
      "section",
      { class: "pubbanner pending", role: "status", "aria-live": "polite" },
      h(
        "div",
        { class: "pubbanner-head" },
        h(
          "div",
          { class: "pubbanner-title" },
          h("span", { class: "pubbanner-dot", "aria-hidden": "true" }),
          h("span", { class: "pubbanner-clock" }, `Publishing to @${handle}… ${elapsedSec}s`),
        ),
      ),
      h(
        "div",
        { class: "pubbanner-detail" },
        "Uploading media container to Meta Threads, posting reply chain, and verifying read-back (typically 10–25s). Keep this tab open.",
      ),
    );
  }
  if (!state.publishNotice) return null;
  const n = state.publishNotice;
  return h(
    "section",
    { class: `pubbanner ${n.kind}`, role: "status", "aria-live": "polite" },
    h(
      "div",
      { class: "pubbanner-head" },
      h("div", { class: "pubbanner-title" }, n.title),
      h(
        "button",
        {
          type: "button",
          class: "ghost pubbanner-dismiss",
          onclick: () => {
            state.publishNotice = null;
            render();
          },
        },
        "Dismiss",
      ),
    ),
    h("div", { class: "pubbanner-detail" }, n.detail),
    n.links.length
      ? h(
          "div",
          { class: "pubbanner-actions" },
          ...n.links.map((lk) =>
            h("a", { class: "pubbanner-link", href: lk.url, target: "_blank", rel: "noopener noreferrer" }, `${lk.label} ↗`),
          ),
        )
      : null,
  );
}

function render(): void {
  clear(root);
  root.className = state.busy ? "busy" : "";
  const body =
    state.tab === "radar"
      ? renderRadarView({
          brand: state.brand,
          runs: state.radarRuns,
          requests: state.radarRequests,
          activeRequestKey: state.radarRequestKey,
          customTopicOpen: state.customTopicOpen,
          busy: state.busy,
          onOpenDraft: (postId, candidateGroup) => void jumpToManagedPost(postId, candidateGroup),
          onStartRequest: (key) => {
            state.radarRequestKey = key;
            render();
          },
          onToggleCustomTopic: () => {
            state.customTopicOpen = !state.customTopicOpen;
            render();
          },
          onSubmitDraftRequest: (input) => void submitDraftRequest(input),
          onCancelDraftRequest: (id) => void cancelDraftRequest(id),
          onRefresh: () => void run("Reload Radar", refreshRadar),
        })
      : state.tab === "analytics"
        ? renderAnalyticsView({
            brand: state.brand,
            insights: state.insights,
            web: state.webAnalytics,
            originFilter: state.analyticsFilter,
            configOpen: state.webConfigOpen,
            busy: state.busy,
            isDemo,
            onOriginFilter: (f) => {
              state.analyticsFilter = f;
              render();
            },
            onSyncThreads: () => void refreshBrandMetrics(),
            onRefreshWeb: () => void triggerWebPull(),
            onToggleConfig: () => {
              state.webConfigOpen = !state.webConfigOpen;
              render();
            },
            onSaveWebConfig: (url, token) => void saveWebConnector(url, token),
            onInspectManagedPost: (postId) => void jumpToManagedPost(postId, null),
          })
        : h("main", { class: "layout" }, renderQueue(), renderPreview(), renderEditor());

  append(root, [renderHeader(), renderPolicyBanner(), renderPublishBanner(), body, state.tab === "queue" ? renderLightbox() : null]);
}

// ---------------------------------------------------------------- boot & global listeners

document.addEventListener("click", () => {
  if (state.brandMenuOpen) {
    state.brandMenuOpen = false;
    render();
  }
});

window.addEventListener("keydown", (e) => {
  if (state.lightbox) {
    if (e.key === "Escape") {
      e.preventDefault();
      state.lightbox = null;
      render();
      return;
    }
    if (e.key === "ArrowLeft") {
      e.preventDefault();
      stepLightbox(-1);
      return;
    }
    if (e.key === "ArrowRight") {
      e.preventDefault();
      stepLightbox(1);
      return;
    }
  }
  if (state.brandMenuOpen && e.key === "Escape") {
    e.preventDefault();
    state.brandMenuOpen = false;
    render();
    return;
  }
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
    e.preventDefault();
    void save();
  }
});

window.addEventListener("beforeunload", (e) => {
  if (isDirty()) e.preventDefault();
});

async function boot(): Promise<void> {
  try {
    state.me = (await state.api.me()).email;
    await refreshBrands();
    let storedBrand: string | null = null;
    try {
      storedBrand = localStorage.getItem("tg_last_brand");
    } catch {
      storedBrand = null;
    }
    const urlBrand = params.get("brand");
    const preferred =
      urlBrand ??
      (storedBrand && state.brands.some((b) => b.id === storedBrand) ? storedBrand : null) ??
      state.brands.find((b) => b.draft_count > 0)?.id ??
      state.brands[0]?.id ??
      "acme";
    await switchBrand(preferred, params.get("week"));
  } catch (e) {
    clear(root);
    append(root, [h("div", { class: "fatal" }, h("strong", null, "Could not load the simulator."), h("p", null, e instanceof Error ? e.message : String(e)))]);
    return;
  }
  render();
}

void boot();
