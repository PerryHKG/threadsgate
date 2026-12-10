/**
 * threadsgate simulator: review the week's queue, see each post rendered the way
 * Threads renders it, tune spacing, and approve the exact bytes you saw.
 */
import type { Segment } from "../core/hash";
import { hasBlocking, lintSegments, type LintFinding } from "../core/lint";
import { slotToUtcIso, utcToLocal } from "../core/schedule";
import { THREADS_MAX_CHARS, countThreadsChars, linkRanges, normalizeNewlines } from "../core/text";
import { ApiError, DemoApi, HttpApi, type Api, type AuditItem, type Brand, type Post } from "./api";
import { append, clear, h, icon } from "./dom";
import { addDays, defaultWeekStart, mondayOf, weekRange } from "./week";

interface Draft {
  segments: Segment[];
  is_made_with_ai: boolean;
  topic_tag: string | null;
  local_date: string;
  slot: string;
}

interface State {
  api: Api;
  me: string;
  brand: Brand | null;
  weekStart: string;
  posts: Post[];
  selectedId: string | null;
  draft: Draft | null;
  audit: AuditItem[];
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

const state: State = {
  api: isDemo ? new DemoApi() : new HttpApi(),
  me: "",
  brand: null,
  weekStart: "",
  posts: [],
  selectedId: null,
  draft: null,
  audit: [],
  dark: params.get("theme") === "dark",
  busy: false,
};

const root = document.getElementById("app") as HTMLElement;

// ---------------------------------------------------------------- helpers

const selected = (): Post | null => state.posts.find((p) => p.id === state.selectedId) ?? null;

function tz(): string {
  return state.brand?.timezone ?? "Asia/Hong_Kong";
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
function toast(msg: string, kind: "ok" | "err" = "ok"): void {
  let el = document.getElementById("toast");
  if (!el) {
    el = h("div", { id: "toast", class: "toast", role: "status", "aria-live": "polite" });
    document.body.appendChild(el);
  }
  el.textContent = msg;
  el.className = `toast show ${kind}`;
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => (el.className = "toast"), 3800);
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

// ---------------------------------------------------------------- data flow

async function loadWeek(): Promise<void> {
  if (!state.brand) return;
  const { from, to } = weekRange(state.weekStart, tz());
  state.posts = await state.api.posts(state.brand.id, from, to);
  if (!state.posts.some((p) => p.id === state.selectedId)) {
    state.selectedId = state.posts[0]?.id ?? null;
  }
  await selectPost(state.selectedId);
}

async function selectPost(id: string | null): Promise<void> {
  state.selectedId = id;
  const p = selected();
  state.draft = p ? draftOf(p) : null;
  state.audit = p ? await state.api.audit(p.id).catch(() => []) : [];
}

function replacePost(p: Post): void {
  state.posts = state.posts.map((x) => (x.id === p.id ? p : x)).sort((a, b) => a.scheduled_at.localeCompare(b.scheduled_at));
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
  await run("Approve", async () => {
    const updated = await state.api.approve(p.id, p.content_sha256);
    replacePost(updated);
    await selectPost(updated.id);
    toast(`Approved ${p.content_sha256.slice(0, 8)} — will publish at ${localParts(p.scheduled_at).time}`);
  });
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

// ---------------------------------------------------------------- render: header

function renderHeader(): HTMLElement {
  const b = state.brand;
  const weekEnd = addDays(state.weekStart, 6);
  const fmt = (d: string) => new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", timeZone: "UTC" }).format(new Date(`${d}T12:00:00Z`));
  const move = (n: number) => () => {
    if (!confirmDiscard()) return;
    state.weekStart = addDays(state.weekStart, n * 7);
    void run("Load week", loadWeek);
  };
  return h(
    "header",
    { class: "topbar" },
    h("div", { class: "brandmark" }, h("span", { class: "logo" }, "@"), h("strong", null, "threadsgate"), isDemo && h("span", { class: "pill demo" }, "DEMO")),
    b &&
      h(
        "div",
        { class: "brandinfo" },
        h("span", null, b.display_name),
        h("span", { class: "muted" }, b.threads_username ? `@${b.threads_username}` : "not connected"),
        h("span", { class: `dot ${b.connected ? "on" : "off"}`, title: b.connected ? "Threads account connected" : "Threads account not connected" }),
      ),
    h(
      "div",
      { class: "weeknav" },
      h("button", { class: "ghost", onclick: move(-1), "aria-label": "Previous week" }, "‹"),
      h("span", null, `${fmt(state.weekStart)} – ${fmt(weekEnd)}`),
      h("button", { class: "ghost", onclick: move(1), "aria-label": "Next week" }, "›"),
    ),
    h(
      "div",
      { class: "who" },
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

// ---------------------------------------------------------------- render: queue

function counts(lint: LintFinding[]): { p0: number; p1: number } {
  return { p0: lint.filter((f) => f.severity === "P0").length, p1: lint.filter((f) => f.severity === "P1").length };
}

function renderQueue(): HTMLElement {
  const byDay = new Map<string, Post[]>();
  for (const p of state.posts) {
    const d = localParts(p.scheduled_at).date;
    byDay.set(d, [...(byDay.get(d) ?? []), p]);
  }
  const total = state.posts.length;
  const approved = state.posts.filter((p) => p.status === "APPROVED" || p.status === "PUBLISHED").length;
  const list = h("nav", { class: "queue", "aria-label": "Week queue" }, h("div", { class: "queuehead" }, h("strong", null, "This week"), h("span", { class: "muted" }, `${approved}/${total} approved`)));
  if (total === 0) append(list, [h("p", { class: "empty" }, "No posts scheduled for this week.")]);
  for (const [day, posts] of byDay) {
    append(list, [h("div", { class: "day" }, dayLabel(day))]);
    for (const p of posts) {
      const c = counts(p.lint);
      const firstLine = (p.segments[0]?.text ?? "").split("\n").find((l) => l.trim()) ?? "(empty)";
      append(list, [
        h(
          "button",
          {
            class: `qitem ${p.id === state.selectedId ? "active" : ""}`,
            onclick: () => {
              if (p.id === state.selectedId || !confirmDiscard()) return;
              void run("Open post", () => selectPost(p.id));
            },
          },
          h("span", { class: "qtime" }, localParts(p.scheduled_at).time),
          h("span", { class: "qtext" }, firstLine),
          h(
            "span",
            { class: "qmeta" },
            h("span", { class: `pill s-${p.status.toLowerCase()}` }, STATUS_LABEL[p.status] ?? p.status),
            c.p0 > 0 && h("span", { class: "pill p0" }, `P0 ×${c.p0}`),
            c.p1 > 0 && h("span", { class: "pill p1" }, `P1 ×${c.p1}`),
            p.segments.length > 1 && h("span", { class: "muted small" }, `${p.segments.length} parts`),
          ),
        ),
      ]);
    }
  }
  return list;
}

// ---------------------------------------------------------------- render: Threads preview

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
    const media =
      seg.media.length === 0
        ? null
        : h(
            "div",
            { class: `tmedia ${seg.media.length > 1 ? "carousel" : "single"}` },
            ...seg.media.map((m) => h("img", { src: state.api.mediaUrl(m), alt: m.alt_text ?? "", loading: "lazy" })),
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
    phone,
    h("p", { class: "muted small center" }, "Preview approximates Threads typography. Exact rendering is confirmed by post-publish read-back."),
  );
}

// ---------------------------------------------------------------- render: editor panel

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

  // Header
  append(panel, [
    h(
      "div",
      { class: "panelhead" },
      h("span", { class: `pill s-${p.status.toLowerCase()}` }, STATUS_LABEL[p.status] ?? p.status),
      h("strong", { id: "schedlabel" }, `${previewParts.weekday} ${previewParts.date} · ${previewParts.time}`),
      h("span", { class: "muted small" }, tz()),
      inPast && editable && h("span", { class: "pill p0" }, "Past time"),
    ),
  ]);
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
        seg.media.length > 0 && h("div", { class: "muted small" }, `${seg.media.length} image(s): ${seg.media.map((m) => m.alt_text ?? "no alt text").join(" · ")}`),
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
        " AI-generated label",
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
  switch (p.status) {
    case "DRAFT":
      append(bar, [
        h("div", { class: "muted small" }, "You are approving exactly the bytes shown in the preview: ", sha),
        h(
          "div",
          { class: "row" },
          h("button", { class: "ghost", onclick: () => void simple("revoke"), disabled: state.busy }, "Reject"),
          h(
            "button",
            {
              class: "primary approve",
              onclick: () => void approve(),
              disabled: blocking || unacked || state.busy,
              title: unacked ? "Acknowledge the brand policy first" : blocking ? "Fix P0 findings first" : "",
            },
            unacked ? "Acknowledge policy first" : blocking ? "Fix P0 to approve" : "Approve exactly this",
          ),
        ),
      ]);
      break;
    case "APPROVED":
      append(bar, [
        h("div", { class: "muted small" }, `Approved by ${p.approved_by ?? "?"} · `, sha),
        h("div", { class: "row" }, h("button", { class: "danger", onclick: () => void simple("revoke"), disabled: state.busy }, "Revoke approval")),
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

function render(): void {
  clear(root);
  root.className = state.busy ? "busy" : "";
  append(root, [renderHeader(), renderPolicyBanner(), h("main", { class: "layout" }, renderQueue(), renderPreview(), renderEditor())]);
}

// ---------------------------------------------------------------- boot

window.addEventListener("keydown", (e) => {
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
    e.preventDefault();
    void save();
  }
});
window.addEventListener("beforeunload", (e) => {
  if (isDirty()) e.preventDefault();
});

async function boot(): Promise<void> {
  const brandId = params.get("brand") ?? "streetcomp";
  try {
    state.me = (await state.api.me()).email;
    state.brand = await state.api.brand(brandId);
    state.weekStart = params.get("week") ?? defaultWeekStart(state.brand.timezone);
    await loadWeek();
  } catch (e) {
    clear(root);
    append(root, [h("div", { class: "fatal" }, h("strong", null, "Could not load the simulator."), h("p", null, e instanceof Error ? e.message : String(e)))]);
    return;
  }
  render();
}

void boot();
