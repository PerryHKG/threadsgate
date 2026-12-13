/** Operator-neutral bilingual sample week for the interactive offline demo. */
import { canonicalPostHash, type Segment } from "../core/hash";
import { lintSegments } from "../core/lint";
import type { BrandPolicy } from "../core/policy";
import { slotToUtcIso } from "../core/schedule";
import { defaultWeekStart } from "./week";
import type { Post, Status } from "./api";

export const ACME_DEMO_POLICY: BrandPolicy = {
  brand_id: "acme",
  display_name: "Acme Pay",
  timezone: "Europe/London",
  slots: ["08:30", "12:30", "18:30"],
  max_posts_per_day: 4,
  primary_post_max_links: 0,
  reply_link_allowed_domains: ["acmepay.example.com"],
  forbidden_link_domains: ["pages.dev", "workers.dev", "bit.ly"],
  banned_terms: ["guaranteed yield", "risk-free returns"],
  require_ai_label: false,
};

interface SamplePost {
  day: number;
  slot: string;
  status?: Status;
  segments: Segment[];
  ai?: boolean;
  topic?: string;
  candidate_group?: string;
  reviewer_note?: string;
  insights?: {
    views: number;
    likes: number;
    replies: number;
    reposts: number;
    quotes: number;
    shares: number;
  };
}

const ACME_SAMPLES: SamplePost[] = [
  {
    day: 6,
    slot: "18:30",
    topic: "TreasuryOps",
    candidate_group: "radar-sun-1830",
    reviewer_note:
      "ThreadsRadar Option A (Data Anomaly) · Source: ECB SEPA Instant Mandate Q4 Clearing Bulletin (within 7d) · Model input: €250k B2B invoice, 48h T+2 float vs 10s SEPA Instant.",
    segments: [
      {
        text: "European banks now clear SEPA Instant wires in under 10 seconds, yet 61% of B2B SaaS treasuries still leave EUR receivables sitting in 48-hour T+2 correspondent queues.\n\nOn €2.4M/month of invoices, two days of trapped float plus a 135 bps weekend buffer costs €38,800/year.",
        media: [{ sha256: "a".repeat(64), ext: "png", alt_text: "Option A · 10s SEPA Instant vs 48h Float Cost" }],
      },
      {
        text: "Run your EUR settlement float delta: https://acmepay.example.com/fx-audit?utm_source=threads&utm_campaign=threadsradar&utm_content=sun-1830-a",
        media: [],
      },
    ],
  },
  {
    day: 6,
    slot: "18:30",
    topic: "FintechOps",
    candidate_group: "radar-sun-1830",
    reviewer_note:
      "ThreadsRadar Option B (Contrarian Fee Breakdown) · Source: UK Payment Systems Regulator Cross-Border Interchange Note (within 7d) · Model input: £180k supplier run across 3 correspondent hops.",
    segments: [
      {
        text: "Why cutting wire fees to £0 rarely lowers a finance team's cross-border bill.\n\nAcross 420 GBP/USD mid-market payouts audited this quarter, zero-fee contracts hid a median 142 bps FX markup — 3.4x the cost of an explicit SWIFT fee at mid-market.",
        media: [{ sha256: "b".repeat(64), ext: "png", alt_text: "Option B · 142 bps Hidden Spread vs Explicit Wire Fee" }],
      },
      {
        text: "Compare your last settlement slip against live mid-market: https://acmepay.example.com/spread-check?utm_source=threads&utm_campaign=threadsradar&utm_content=sun-1830-b",
        media: [],
      },
    ],
  },
  {
    day: 6,
    slot: "18:30",
    topic: "PaymentControls",
    candidate_group: "radar-sun-1830",
    reviewer_note:
      "ThreadsRadar Option C (Checklist Hook) · Source: Q4 SaaS Controller Close Survey (within 7d) · Model input: 180 finance teams comparing dual-control hash sign-off vs spreadsheet cutoffs.",
    segments: [
      {
        text: "Three pre-close checks before approving Friday's multi-currency supplier batch:\n\n1. Lock FX rate timestamps inside weekday liquidity hours\n2. Strip duplicate SHA/BEN intermediary charges\n3. Bind payout batch approval to an immutable payload hash",
        media: [{ sha256: "c".repeat(64), ext: "png", alt_text: "Option C · Pre-Close Multi-Currency Treasury Gate" }],
      },
      {
        text: "10-point treasury FX audit worksheet: https://acmepay.example.com/fx-audit?utm_source=threads&utm_campaign=threadsradar&utm_content=sun-1830-c",
        media: [],
      },
    ],
  },
  {
    day: 0,
    slot: "08:30",
    status: "PUBLISHED",
    topic: "TreasuryOps",
    insights: { views: 4820, likes: 94, replies: 27, reposts: 16, quotes: 5, shares: 31 },
    segments: [
      {
        text: "Most finance teams obsess over a £15 SWIFT wire fee while quietly losing £2,100 on the same invoice to an unquoted weekend FX buffer.\n\nAlways pull the mid-market timestamp beside every settlement slip.",
        media: [],
      },
      { text: "Mid-market FX delta benchmark: https://acmepay.example.com/spread-check", media: [] },
    ],
  },
  {
    day: 0,
    slot: "18:30",
    topic: "Treasury",
    segments: [
      {
        text: "**Why \"zero-fee\" wire transfers rarely mean zero cost for your finance team.**\nWhen a payment provider advertises zero wire fees, the margin almost always moves into the reference exchange rate. Across 420 mid-market GBP/USD settlements we benchmarked last quarter, the median hidden spread against mid-market was 168 basis points. Always ask your provider for an timestamped mid-market delta alongside every settlement receipt before signing an annual volume commitment.",
        media: [],
      },
      { text: "Spread calculator: https://acmepay.example.com/spread-check", media: [] },
    ],
  },
  {
    day: 1,
    slot: "12:30",
    segments: [
      {
        text: "Quick benchmark from 180 SaaS finance teams:\n\nMedian month-end close dropped from 8.5 days to 3.2 days once payout approvals used hash-locked maker-checker sign-off.",
        media: [],
      },
      { text: "Full dataset: [TODO: insert verified acmepay.example.com benchmark URL]", media: [] },
    ],
  },
  {
    day: 2,
    slot: "08:30",
    segments: [
      {
        text: "Our Q4 European settlement latency report is live at acmepay.example.com/q4-latency — how fast are your SEPA Instant rails clearing?",
        media: [],
      },
    ],
  },
  {
    day: 3,
    slot: "18:30",
    status: "APPROVED",
    topic: "PaymentControls",
    segments: [
      {
        text: "Governance question for founders using AI agents in production:\n\nWhich actions in your stack still require a cryptographic human checker before execution?",
        media: [],
      },
    ],
  },
];

export const ATELIER_DEMO_POLICY: BrandPolicy = {
  brand_id: "atelier",
  display_name: "Atelier Kōbō 工坊",
  timezone: "Asia/Hong_Kong",
  slots: ["08:30", "12:30", "19:30"],
  max_posts_per_day: 3,
  primary_post_max_links: 0,
  reply_link_allowed_domains: ["atelierkobo.example.com"],
  forbidden_link_domains: ["pages.dev", "workers.dev"],
  banned_terms: ["限時必搶", "全網最低"],
  require_ai_label: false,
};

const ATELIER_SAMPLES: SamplePost[] = [
  {
    day: 0,
    slot: "19:30",
    status: "PUBLISHED",
    topic: "工藝筆記",
    insights: { views: 3190, likes: 78, replies: 19, reposts: 11, quotes: 3, shares: 22 },
    segments: [
      {
        text: "買實木餐枱最易中伏嘅位唔係木種，而係桌面厚度寫「35mm」其實係中間空心加邊條貼皮。\n\n睇枱底接縫同螺絲孔邊緣，三秒就分到係直拼實木定夾板貼皮。",
        media: [],
      },
      { text: "實木驗貨檢查表：https://atelierkobo.example.com/care-guide", media: [] },
    ],
  },
  {
    day: 4,
    slot: "08:30",
    topic: "工藝筆記",
    segments: [
      {
        text: "揀一張可以用十年嘅實木書枱，唔係睇木紋有幾靚，而係摸枱底嗰三條伸縮縫。\n\n香港春天濕度 90%、冬天開暖氣跌到 45%，無預留活榫餘量嘅直拼板，第二年一定由中間裂開。",
        media: [{ sha256: "d".repeat(64), ext: "jpg", alt_text: "白橡木活榫伸縮縫結構剖面圖" }],
      },
      { text: "實木家具濕度保養指南：https://atelierkobo.example.com/care-guide", media: [] },
    ],
  },
  {
    day: 5,
    slot: "19:30",
    status: "APPROVED",
    topic: "空間設計",
    segments: [
      {
        text: "書房燈光最忌只裝一盞吸頂白光。\n\n試下將色溫鎖喺 3000K，再用一盞 45 度角閱讀檯燈補桌面照度，夜晚睇書對眼會舒服好多。",
        media: [{ sha256: "e".repeat(64), ext: "jpg", alt_text: "3000K 雙層次書房照明佈局示意圖" }],
      },
      { text: "照明色溫對照表：https://atelierkobo.example.com/lighting", media: [] },
    ],
  },
];

export async function demoPosts(): Promise<Post[]> {
  const out: Post[] = [];
  const buildFor = async (brandId: string, policy: BrandPolicy, prefix: string, list: SamplePost[]) => {
    const monday = new Date(`${defaultWeekStart(policy.timezone)}T00:00:00Z`);
    for (const [i, s] of list.entries()) {
      const day = new Date(monday);
      day.setUTCDate(day.getUTCDate() + s.day);
      const scheduled = slotToUtcIso(day.toISOString().slice(0, 10), s.slot, policy.timezone);
      const isAi = s.ai ?? false;
      const sha = await canonicalPostHash({ brand_id: brandId, segments: s.segments, is_made_with_ai: isAi, topic_tag: s.topic ?? null });
      const now = new Date().toISOString();
      const status = s.status ?? "DRAFT";
      const approved = status === "APPROVED" || status === "PUBLISHED";
      const published =
        status === "PUBLISHED"
          ? s.segments.map((_, segIdx) => ({ segment: segIdx, media_id: `demo-live-${prefix}-${i}-${segIdx}`, permalink: null, match: true }))
          : [];
      out.push({
        id: `${prefix}_${i}`,
        brand_id: brandId,
        batch_id: "demo-week",
        candidate_group: s.candidate_group ?? null,
        reviewer_note: s.reviewer_note ?? null,
        scheduled_at: scheduled,
        status,
        segments: s.segments,
        is_made_with_ai: isAi,
        topic_tag: s.topic ?? null,
        content_sha256: sha,
        approved_sha256: approved ? sha : null,
        approved_by: approved ? "approver@example.com" : null,
        approved_at: approved ? now : null,
        lint: lintSegments(s.segments, policy, { isMadeWithAi: isAi }),
        attempt_count: status === "PUBLISHED" ? 1 : 0,
        last_error: null,
        published,
        insights: s.insights
          ? {
              media_id: `demo-live-${prefix}-${i}-0`,
              ...s.insights,
              fetched_at: now,
              error: null,
            }
          : null,
        updated_at: now,
      });
    }
  };
  await buildFor("acme", ACME_DEMO_POLICY, "demo", ACME_SAMPLES);
  await buildFor("atelier", ATELIER_DEMO_POLICY, "atdemo", ATELIER_SAMPLES);
  return out;
}
