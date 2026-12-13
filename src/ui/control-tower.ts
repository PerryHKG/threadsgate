/**
 * Control Tower views for the `Radar` and `Analytics` header tabs.
 * Pure DOM construction (`h()` / `textContent`, zero dynamic `innerHTML`),
 * tabular numerals, mobile-first 390x844px layout, and >= 44x44px interactive controls.
 */
import type {
  Brand,
  HookRanking,
  InsightsSummary,
  PostOrigin,
  RadarDraftRequestInput,
  RadarDraftRequestView,
  RadarRunView,
  RadarTopic,
  WebAnalyticsView,
} from "./api";
import { h } from "./dom";

export type AnalyticsOriginFilter = "all" | PostOrigin;

function fmtNum(n: number | null | undefined): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return "—";
  if (n >= 10000) return `${(n / 1000).toFixed(0)}k`;
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
  return String(Math.round(n));
}

function fmtShortDate(iso: string | null | undefined, timeZone: string): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(0, 10);
  try {
    return new Intl.DateTimeFormat("en-GB", {
      day: "numeric",
      month: "short",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
      timeZone,
    }).format(d);
  } catch {
    return iso.slice(0, 16).replace("T", " ");
  }
}

function fmtPct(numVal: number, denVal: number): string {
  if (!denVal || denVal <= 0) return "—";
  return `${((numVal / denVal) * 100).toFixed(1)}%`;
}

const RADAR_STATUS_LABEL: Record<RadarTopic["status"], string> = {
  drafted: "Drafted",
  watching: "Watching",
  parked: "Parked",
  skipped_dup: "Skipped",
};

const REQ_STATUS_LABEL: Record<RadarDraftRequestView["status"], string> = {
  PENDING: "Queued for Studio",
  FULFILLED: "Drafted",
  CANCELLED: "Cancelled",
};

// ---------------------------------------------------------------- Radar tab

export interface RadarViewCallbacks {
  brand: Brand | null;
  runs: RadarRunView[];
  requests: RadarDraftRequestView[];
  activeRequestKey: string | null;
  customTopicOpen: boolean;
  busy: boolean;
  onOpenDraft(postId: string | null, candidateGroup: string | null): void;
  onStartRequest(key: string | null): void;
  onToggleCustomTopic(): void;
  onSubmitDraftRequest(input: RadarDraftRequestInput): void;
  onCancelDraftRequest(id: string): void;
  onRefresh(): void;
}

export function renderRadarView(cb: RadarViewCallbacks): HTMLElement {
  const tz = cb.brand?.timezone ?? "Asia/Hong_Kong";
  const brandId = cb.brand?.id ?? "";
  const latest = cb.runs[0] ?? null;
  const activeRequests = cb.requests.filter((r) => r.status !== "CANCELLED");
  const pendingCount = cb.requests.filter((r) => r.status === "PENDING").length;

  const findReqByTitle = (title: string): RadarDraftRequestView | undefined => {
    const key = title.trim().toLowerCase();
    return (
      cb.requests.find((r) => r.status === "PENDING" && r.topic_title.trim().toLowerCase() === key) ??
      cb.requests.find((r) => r.status === "FULFILLED" && r.topic_title.trim().toLowerCase() === key)
    );
  };

  const head = h(
    "div",
    { class: "ct-head" },
    h(
      "div",
      { class: "ct-head-text" },
      h("h2", { class: "ct-title" }, "ThreadsRadar · Topic Intelligence"),
      h(
        "p",
        { class: "muted small" },
        latest
          ? `Latest scan ${fmtShortDate(latest.run_at, tz)}${latest.market ? ` · Market: ${latest.market}` : ""} · ${latest.topics.length} topic signal(s)${pendingCount > 0 ? ` · ${pendingCount} queued for Studio` : ""}`
          : "Automated news & trend scans pushed by your ThreadsRadar agent appear here. Tap + Request Draft on any topic to send it to Studio.",
      ),
    ),
    h(
      "div",
      { class: "ct-head-btns" },
      brandId &&
        h(
          "button",
          { type: "button", class: "ghost insbtn", disabled: cb.busy, onclick: cb.onToggleCustomTopic },
          cb.customTopicOpen ? "Close Custom" : "+ Custom Topic",
        ),
      h(
        "button",
        { type: "button", class: "ghost insbtn", disabled: cb.busy, onclick: cb.onRefresh },
        "↻ Reload",
      ),
    ),
  );

  // ---- Optional "+ Custom Topic" inline form ----
  let customTitleInput: HTMLInputElement | null = null;
  let customNoteInput: HTMLInputElement | null = null;
  const customForm =
    cb.customTopicOpen && brandId
      ? h(
          "form",
          {
            class: "ct-card radar-custom-form",
            onsubmit: (e: Event) => {
              e.preventDefault();
              const title = customTitleInput?.value.trim() ?? "";
              if (!title) return;
              cb.onSubmitDraftRequest({
                brand_id: brandId,
                topic_title: title,
                human_note: customNoteInput?.value.trim() || null,
              });
            },
          },
          h("h3", { class: "ct-sub" }, "Queue Custom Topic for Studio"),
          h(
            "label",
            { class: "ct-field" },
            "Topic headline or news angle",
            (customTitleInput = h("input", {
              type: "text",
              required: true,
              maxlength: "200",
              placeholder: "e.g. Q4 SaaS fee hike — hidden cost breakdown for teams",
            }) as HTMLInputElement),
          ),
          h(
            "label",
            { class: "ct-field" },
            "Optional Studio instruction (archetype, focus, URL)",
            (customNoteInput = h("input", {
              type: "text",
              maxlength: "400",
              placeholder: "e.g. Use Archetype E chat format + link /calculator",
            }) as HTMLInputElement),
          ),
          h(
            "div",
            { class: "radar-actions" },
            h("button", { type: "submit", class: "primary insbtn", disabled: cb.busy }, "Send to Studio Queue"),
            h("button", { type: "button", class: "ghost insbtn", disabled: cb.busy, onclick: cb.onToggleCustomTopic }, "Cancel"),
          ),
        )
      : null;

  // ---- Human -> Studio Draft Requests Strip ----
  const requestsStrip =
    activeRequests.length > 0
      ? h(
          "section",
          { class: "ct-card radar-reqs" },
          h(
            "div",
            { class: "ct-head" },
            h(
              "div",
              { class: "ct-head-text" },
              h("h3", { class: "ct-sub" }, `Requested for Studio (${pendingCount} pending)`),
              h(
                "p",
                { class: "muted small" },
                "Prioritized automatically on the next ThreadsRadar × Studio v2.0 run via GET /api/agent/radar/requests.",
              ),
            ),
          ),
          h(
            "div",
            { class: "radar-req-list" },
            ...activeRequests.slice(0, 10).map((req) =>
              h(
                "div",
                { class: `radar-req-row st-${req.status.toLowerCase()}` },
                h(
                  "div",
                  { class: "radar-req-main" },
                  h(
                    "div",
                    { class: "radar-meta" },
                    h("span", { class: `pill radar-req-${req.status.toLowerCase()}` }, REQ_STATUS_LABEL[req.status]),
                    req.market && h("span", { class: "pill" }, req.market),
                    h("span", { class: "muted small" }, fmtShortDate(req.requested_at, tz)),
                  ),
                  h("strong", { class: "radar-req-title" }, req.topic_title),
                  req.human_note && h("p", { class: "muted small radar-reason" }, `Note: ${req.human_note}`),
                ),
                h(
                  "div",
                  { class: "radar-actions" },
                  req.status === "PENDING" &&
                    h(
                      "button",
                      {
                        type: "button",
                        class: "ghost insbtn",
                        disabled: cb.busy,
                        onclick: () => cb.onCancelDraftRequest(req.id),
                      },
                      "Cancel",
                    ),
                  req.status === "FULFILLED" &&
                    req.fulfilled_post_id &&
                    h(
                      "button",
                      {
                        type: "button",
                        class: "ghost radar-jump",
                        onclick: () => cb.onOpenDraft(req.fulfilled_post_id, null),
                      },
                      "Open draft in Queue →",
                    ),
                ),
              ),
            ),
          ),
        )
      : null;

  if (!latest) {
    return h(
      "main",
      { class: "ct-shell" },
      head,
      customForm,
      requestsStrip,
      h(
        "section",
        { class: "ct-card ct-empty" },
        h("strong", null, "No ThreadsRadar scans logged for this project yet."),
        h(
          "p",
          { class: "muted small" },
          "When your scheduled ThreadsRadar agent runs, it posts discovered topics to ",
          h("code", null, "POST /api/agent/radar/runs"),
          " so you can inspect top topics, sources, and tap + Request Draft on any angle.",
        ),
      ),
    );
  }

  const renderTopicCard = (runId: string, t: RadarTopic, idx: number) => {
    const canJump = Boolean(t.post_id || t.candidate_group);
    const existingReq = !canJump ? findReqByTitle(t.title) : undefined;
    const reqKey = `${runId}:${idx}`;
    const isPrompting = cb.activeRequestKey === reqKey;
    let noteInput: HTMLInputElement | null = null;

    return h(
      "article",
      { class: `radar-item st-${t.status}` },
      h(
        "div",
        { class: "radar-meta" },
        h("span", { class: "radar-rank" }, `#${idx + 1}`),
        t.heat_score !== null && h("span", { class: "pill radar-heat" }, `Heat ${t.heat_score}`),
        t.market && h("span", { class: "pill" }, t.market),
        h("span", { class: `pill radar-st-${t.status}` }, RADAR_STATUS_LABEL[t.status]),
        existingReq?.status === "PENDING" && h("span", { class: "pill radar-req-pending" }, "✓ Queued for Studio"),
        t.source_name && h("span", { class: "muted small radar-src" }, t.source_name),
      ),
      h("h3", { class: "radar-title" }, t.title),
      t.angle && h("p", { class: "radar-angle" }, t.angle),
      t.reason && h("p", { class: "muted small radar-reason" }, t.reason),
      h(
        "div",
        { class: "radar-actions" },
        t.source_url &&
          h(
            "a",
            { class: "radar-link", href: t.source_url, target: "_blank", rel: "noopener" },
            "↗ Source",
          ),
        canJump &&
          h(
            "button",
            {
              type: "button",
              class: "ghost radar-jump",
              onclick: () => cb.onOpenDraft(t.post_id, t.candidate_group),
            },
            "Open draft in Queue →",
          ),
        !canJump &&
          existingReq?.status === "FULFILLED" &&
          existingReq.fulfilled_post_id &&
          h(
            "button",
            {
              type: "button",
              class: "ghost radar-jump",
              onclick: () => cb.onOpenDraft(existingReq.fulfilled_post_id, null),
            },
            "Open draft in Queue →",
          ),
        !canJump &&
          existingReq?.status === "PENDING" &&
          h(
            "button",
            {
              type: "button",
              class: "ghost insbtn",
              disabled: cb.busy,
              onclick: () => cb.onCancelDraftRequest(existingReq.id),
            },
            "Cancel Request",
          ),
        !canJump &&
          !existingReq &&
          brandId &&
          !isPrompting &&
          h(
            "button",
            {
              type: "button",
              class: "primary radar-req-btn",
              disabled: cb.busy,
              onclick: () => cb.onStartRequest(reqKey),
            },
            "+ Request Draft",
          ),
      ),
      isPrompting &&
        brandId &&
        h(
          "form",
          {
            class: "radar-inline-form",
            onsubmit: (e: Event) => {
              e.preventDefault();
              cb.onSubmitDraftRequest({
                brand_id: brandId,
                radar_run_id: runId,
                topic_title: t.title,
                angle: t.angle,
                market: t.market,
                source_name: t.source_name,
                source_url: t.source_url,
                published_at: t.published_at,
                human_note: noteInput?.value.trim() || null,
              });
            },
          },
          (noteInput = h("input", {
            type: "text",
            maxlength: "400",
            class: "radar-note-input",
            placeholder: "Optional note for Studio (e.g. Archetype E chat, focus on hidden fee delta)",
          }) as HTMLInputElement),
          h(
            "div",
            { class: "radar-actions" },
            h("button", { type: "submit", class: "primary insbtn", disabled: cb.busy }, "Send to Studio Queue"),
            h("button", { type: "button", class: "ghost insbtn", disabled: cb.busy, onclick: () => cb.onStartRequest(null) }, "Cancel"),
          ),
        ),
    );
  };

  const olderRuns = cb.runs.slice(1);
  return h(
    "main",
    { class: "ct-shell" },
    head,
    customForm,
    requestsStrip,
    h(
      "section",
      { class: "ct-card" },
      latest.summary && h("p", { class: "ct-summary" }, latest.summary),
      h("div", { class: "radar-list" }, ...latest.topics.map((t, i) => renderTopicCard(latest.id, t, i))),
    ),
    olderRuns.length > 0 &&
      h(
        "section",
        { class: "ct-card" },
        h("h3", { class: "ct-sub" }, `Earlier Scans (${olderRuns.length})`),
        ...olderRuns.map((run) =>
          h(
            "details",
            { class: "radar-hist" },
            h(
              "summary",
              null,
              h("span", null, `${fmtShortDate(run.run_at, tz)}${run.market ? ` · ${run.market}` : ""}`),
              h("span", { class: "muted small" }, `${run.topics.length} topic(s)`),
            ),
            run.summary && h("p", { class: "muted small" }, run.summary),
            h("div", { class: "radar-list" }, ...run.topics.map((t, i) => renderTopicCard(run.id, t, i))),
          ),
        ),
      ),
  );
}

// ---------------------------------------------------------------- Analytics tab

export interface AnalyticsViewCallbacks {
  brand: Brand | null;
  insights: InsightsSummary | null;
  web: WebAnalyticsView | null;
  originFilter: AnalyticsOriginFilter;
  configOpen: boolean;
  busy: boolean;
  isDemo: boolean;
  onOriginFilter(f: AnalyticsOriginFilter): void;
  onSyncThreads(): void;
  onRefreshWeb(): void;
  onToggleConfig(): void;
  onSaveWebConfig(url: string, token: string): void;
  onInspectManagedPost(postId: string): void;
}

export function renderAnalyticsView(cb: AnalyticsViewCallbacks): HTMLElement {
  const tz = cb.brand?.timezone ?? "Asia/Hong_Kong";
  const ins = cb.insights;
  const web = cb.web;

  // ---- Section 1: Full-Account Threads Monitoring (threadsgate + native posts) ----
  const allPosts: HookRanking[] = ins?.all_posts ?? ins?.top_hooks ?? [];
  const filteredPosts =
    cb.originFilter === "all" ? allPosts : allPosts.filter((p) => p.source === cb.originFilter);

  const threadsHead = h(
    "div",
    { class: "ct-head" },
    h(
      "div",
      { class: "ct-head-text" },
      h("h2", { class: "ct-title" }, "Threads Monitoring · Full Account (30d)"),
      h(
        "p",
        { class: "muted small" },
        ins
          ? `${ins.published_posts} original post(s) tracked (${ins.managed_posts} via threadsgate · ${ins.native_posts} native/phone)${ins.last_synced_at ? ` · Synced ${fmtShortDate(ins.last_synced_at, tz)}` : ""}`
          : "Tracks every original post on this Threads account — both governed threadsgate posts and direct native posts.",
      ),
    ),
    h(
      "button",
      {
        type: "button",
        class: "primary insbtn",
        disabled: cb.busy || !cb.brand?.connected,
        onclick: cb.onSyncThreads,
      },
      "↻ Sync All Threads Posts",
    ),
  );

  const kpiCell = (label: string, value: string, sub?: string) =>
    h(
      "div",
      { class: "ct-kpi" },
      h("span", { class: "ct-kpi-val" }, value),
      h("span", { class: "ct-kpi-lbl" }, label),
      sub && h("span", { class: "ct-kpi-sub" }, sub),
    );

  const threadsKpis = h(
    "div",
    { class: "ct-kpis" },
    kpiCell("Followers", fmtNum(ins?.account?.followers_count)),
    kpiCell("30d Views", fmtNum(ins?.totals.views ?? 0)),
    kpiCell("30d Likes", fmtNum(ins?.totals.likes ?? 0)),
    kpiCell("30d Replies", fmtNum(ins?.totals.replies ?? 0)),
    kpiCell("Reposts + Shares", fmtNum((ins?.totals.reposts ?? 0) + (ins?.totals.quotes ?? 0) + (ins?.totals.shares ?? 0))),
    kpiCell("Threads Link Clicks", fmtNum(ins?.account?.link_clicks_30d)),
  );

  const filterBar = h(
    "div",
    { class: "ct-filters", role: "tablist", "aria-label": "Filter posts by origin" },
    ...(
      [
        ["all", `All Posts (${allPosts.length})`],
        ["threadsgate", `via threadsgate (${ins?.managed_posts ?? 0})`],
        ["native", `Native / Phone (${ins?.native_posts ?? 0})`],
      ] as [AnalyticsOriginFilter, string][]
    ).map(([key, label]) =>
      h(
        "button",
        {
          type: "button",
          role: "tab",
          "aria-selected": cb.originFilter === key ? "true" : "false",
          class: `ct-filter-btn ${cb.originFilter === key ? "active" : ""}`,
          onclick: () => cb.onOriginFilter(key),
        },
        label,
      ),
    ),
  );

  const renderPostRow = (item: HookRanking, idx: number) => {
    const m = item.metrics;
    const isNative = item.source === "native";
    const amp = (m.reposts ?? 0) + (m.quotes ?? 0) + (m.shares ?? 0);
    return h(
      "div",
      { class: "ct-post-row" },
      h(
        "div",
        { class: "ct-post-main" },
        h(
          "div",
          { class: "ct-post-tags" },
          h("span", { class: "radar-rank" }, `#${idx + 1}`),
          h("span", { class: `pill ${isNative ? "src-native" : "src-tg"}` }, isNative ? "Native / Phone" : "via threadsgate"),
          item.topic_tag && h("span", { class: "pill" }, `#${item.topic_tag}`),
          h("span", { class: "muted small" }, fmtShortDate(item.scheduled_at, tz)),
        ),
        h("div", { class: "ct-post-hook" }, item.hook || "(media-only post)"),
        h(
          "div",
          { class: "ct-post-metrics" },
          h("strong", null, `${fmtNum(m.views)} views`),
          h("span", null, `${fmtNum(m.likes)} likes`),
          h("span", null, `${fmtNum(m.replies)} replies`),
          h("span", null, `${fmtNum(amp)} reposts/shares`),
          item.engagement_rate !== null && h("span", { class: "muted" }, `${(item.engagement_rate * 100).toFixed(1)}% eng.`),
        ),
      ),
      h(
        "div",
        { class: "ct-post-actions" },
        item.permalink &&
          h("a", { class: "radar-link", href: item.permalink, target: "_blank", rel: "noopener" }, "↗ Threads"),
        item.post_id &&
          h(
            "button",
            {
              type: "button",
              class: "ghost ct-inspect-btn",
              onclick: () => cb.onInspectManagedPost(item.post_id!),
            },
            "Inspect →",
          ),
      ),
    );
  };

  const threadsCard = h(
    "section",
    { class: "ct-card" },
    threadsHead,
    threadsKpis,
    filterBar,
    filteredPosts.length > 0
      ? h("div", { class: "ct-post-list" }, ...filteredPosts.map(renderPostRow))
      : h(
          "p",
          { class: "muted small ct-empty-inline" },
          "No posts in this filter yet. Click “↻ Sync All Threads Posts” to pull both threadsgate and native phone posts from Meta.",
        ),
  );

  // ---- Section 2: Website Traffic & Payment Conversion Funnel ----
  const wData = web?.data ?? null;
  let urlInputRef: HTMLInputElement | null = null;
  let tokenInputRef: HTMLInputElement | null = null;

  const webHead = h(
    "div",
    { class: "ct-head" },
    h(
      "div",
      { class: "ct-head-text" },
      h("h2", { class: "ct-title" }, "Website Traffic & Payment Funnel (30d)"),
      h(
        "p",
        { class: "muted small" },
        wData
          ? `${wData.site_url ?? web?.configured_url ?? "Connected site"} · ${web?.source_mode === "pull" ? "Live pull" : "Agent push"}${web?.fetched_at ? ` · Updated ${fmtShortDate(web.fetched_at, tz)}` : ""}`
          : "Connect your site's zero-PII analytics summary endpoint (or push snapshots via agent) to see UTM clicks, top pages, and payment attempts.",
      ),
    ),
    h(
      "div",
      { class: "ct-head-btns" },
      web?.configured_url &&
        h(
          "button",
          { type: "button", class: "ghost insbtn", disabled: cb.busy, onclick: cb.onRefreshWeb },
          "↻ Sync Web",
        ),
      !cb.isDemo &&
        h(
          "button",
          { type: "button", class: "ghost insbtn", disabled: cb.busy, onclick: cb.onToggleConfig },
          cb.configOpen ? "Close Setup" : "⚙ Site Connector",
        ),
    ),
  );

  const configForm =
    cb.configOpen &&
    h(
      "form",
      {
        class: "ct-cfg",
        onsubmit: (e: Event) => {
          e.preventDefault();
          cb.onSaveWebConfig(urlInputRef?.value ?? "", tokenInputRef?.value ?? "");
        },
      },
      h("strong", null, "HTTPS Summary Pull Connector (Human-Only)"),
      h(
        "p",
        { class: "muted small" },
        "Paste your website's HTTPS summary endpoint (e.g. ",
        h("code", null, "https://yoursite.com/api/v12/analytics/summary"),
        "). Bearer token is AES-GCM encrypted at rest and never shown again.",
      ),
      h(
        "label",
        { class: "ct-field" },
        h("span", null, "Analytics Summary URL (leave blank to clear)"),
        (urlInputRef = h("input", {
          type: "url",
          placeholder: "https://example.com/api/analytics/summary",
          value: web?.configured_url ?? "",
        }) as HTMLInputElement),
      ),
      h(
        "label",
        { class: "ct-field" },
        h("span", null, web?.has_token ? "Bearer Token (stored encrypted — enter new value to rotate)" : "Bearer Token (optional)"),
        (tokenInputRef = h("input", {
          type: "password",
          placeholder: web?.has_token ? "•••••••• (unchanged if blank)" : "ANALYTICS_READ_KEY",
          autocomplete: "off",
        }) as HTMLInputElement),
      ),
      h(
        "div",
        { class: "row" },
        h("button", { type: "submit", class: "primary insbtn", disabled: cb.busy }, "Save Connector"),
      ),
    );

  const renderTable = (title: string, cols: [string, string, string?], rows: Array<[string, string, string?]>, emptyText: string) =>
    h(
      "div",
      { class: "ct-panel" },
      h("h3", { class: "ct-sub" }, title),
      rows.length === 0
        ? h("p", { class: "muted small" }, emptyText)
        : h(
            "table",
            { class: "ct-table" },
            h(
              "thead",
              null,
              h(
                "tr",
                null,
                h("th", null, cols[0]),
                cols[2] && h("th", null, cols[1]),
                h("th", { class: "num" }, cols[2] ?? cols[1]),
              ),
            ),
            h(
              "tbody",
              null,
              ...rows.map((r) =>
                h(
                  "tr",
                  null,
                  h("td", { class: "ct-cell-main" }, r[0]),
                  cols[2] && h("td", { class: "muted small" }, r[1]),
                  h("td", { class: "num" }, cols[2] ? (r[2] ?? "0") : r[1]),
                ),
              ),
            ),
          ),
    );

  const webBody = wData
    ? [
        h(
          "div",
          { class: "ct-funnel" },
          kpiCell("Page Visits", fmtNum(wData.totals.visits), "Zero-PII sessions"),
          kpiCell("Tool / Calc Runs", fmtNum(wData.totals.tool_uses), `${fmtPct(wData.totals.tool_uses, wData.totals.visits)} of visits`),
          kpiCell("Payment Sheet Opens", fmtNum(wData.totals.payment_opens), `${fmtPct(wData.totals.payment_opens, wData.totals.visits)} intent`),
          kpiCell("Payment Click Attempts", fmtNum(wData.totals.payment_clicks), `${fmtPct(wData.totals.payment_clicks, wData.totals.payment_opens)} of opens`),
        ),
        h(
          "div",
          { class: "ct-grid2" },
          renderTable(
            "Clicks by Post / UTM Content",
            ["Post Tag (utm_content / ref)", "Landing Page", "Visits"],
            wData.by_utm_content.slice(0, 12).map((u) => [
              u.content,
              `${u.source ? `${u.source} · ` : ""}${u.landing_path ?? "/"}`,
              fmtNum(u.visits),
            ]),
            "No UTM-tagged post clicks recorded in this window yet.",
          ),
          renderTable(
            "Top Landing Pages",
            ["Page Path", "Top Source", "Visits"],
            wData.by_page.slice(0, 12).map((p) => [p.path, p.top_source ?? "—", fmtNum(p.visits)]),
            "No page-level breakdown recorded yet.",
          ),
          renderTable(
            "Traffic Sources",
            ["Source / Campaign", "Medium", "Visits"],
            wData.by_source.slice(0, 12).map((s) => [
              s.campaign && s.campaign !== "none" ? `${s.source} · ${s.campaign}` : s.source,
              s.medium && s.medium !== "none" ? s.medium : "—",
              fmtNum(s.visits),
            ]),
            "No traffic source rows yet.",
          ),
          renderTable(
            "All Funnel & Payment Events",
            ["Event", "Count"],
            wData.by_event.slice(0, 15).map((ev) => [ev.label ? `${ev.label} (${ev.event})` : ev.event, fmtNum(ev.count)]),
            "No funnel events recorded yet.",
          ),
        ),
        wData.notes && h("p", { class: "muted small" }, wData.notes),
      ]
    : [
        h(
          "p",
          { class: "muted small ct-empty-inline" },
          "No website conversion data yet. Click “⚙ Site Connector” to pull from your website's summary API, or push zero-PII counts via ",
          h("code", null, "POST /api/agent/analytics/web"),
          ".",
        ),
      ];

  const webCard = h(
    "section",
    { class: "ct-card" },
    webHead,
    web?.error && h("div", { class: "note err" }, `Last pull error: ${web.error}`),
    configForm,
    ...webBody,
  );

  return h("main", { class: "ct-shell" }, threadsCard, webCard);
}
