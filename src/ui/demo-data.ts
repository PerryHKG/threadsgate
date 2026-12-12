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

const ACME_SAMPLES: { day: number; slot: string; status?: Status; segments: Segment[]; ai?: boolean; topic?: string }[] = [
  {
    day: 0,
    slot: "08:30",
    topic: "FintechOps",
    segments: [
      {
        text: "Most cross-border B2B invoices lose 1.4%–2.2% before they ever hit your ERP.\n\nThree silent leaks we see in Series A treasury audits:\n\n1️⃣ Auto-converting USD payouts into GBP on weekend spreads\n2️⃣ Unhedged 45-day supplier terms\n3️⃣ Double correspondent wire fees\n\nSwipe the breakdown →",
        media: [
          { sha256: "a".repeat(64), ext: "png", alt_text: "01 · Weekend FX Spread Leak (142 bps)" },
          { sha256: "b".repeat(64), ext: "png", alt_text: "02 · Correspondent Wire Hop Anatomy" },
          { sha256: "c".repeat(64), ext: "png", alt_text: "03 · Pre-Release Treasury Checklist" },
        ],
      },
      { text: "10-point treasury FX audit worksheet: https://acmepay.example.com/fx-audit", media: [] },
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

const ATELIER_SAMPLES: { day: number; slot: string; status?: Status; segments: Segment[]; ai?: boolean; topic?: string }[] = [
  {
    day: 0,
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
    day: 1,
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
  const buildFor = async (
    brandId: string,
    policy: BrandPolicy,
    prefix: string,
    list: { day: number; slot: string; status?: Status; segments: Segment[]; ai?: boolean; topic?: string }[],
  ) => {
    const monday = new Date(`${defaultWeekStart(policy.timezone)}T00:00:00Z`);
    for (const [i, s] of list.entries()) {
      const day = new Date(monday);
      day.setUTCDate(day.getUTCDate() + s.day);
      const scheduled = slotToUtcIso(day.toISOString().slice(0, 10), s.slot, policy.timezone);
      const isAi = s.ai ?? false;
      const sha = await canonicalPostHash({ brand_id: brandId, segments: s.segments, is_made_with_ai: isAi, topic_tag: s.topic ?? null });
      const now = new Date().toISOString();
      const approved = s.status === "APPROVED";
      out.push({
        id: `${prefix}_${i}`,
        brand_id: brandId,
        batch_id: "demo-week",
        scheduled_at: scheduled,
        status: s.status ?? "DRAFT",
        segments: s.segments,
        is_made_with_ai: isAi,
        topic_tag: s.topic ?? null,
        content_sha256: sha,
        approved_sha256: approved ? sha : null,
        approved_by: approved ? "approver@example.com" : null,
        approved_at: approved ? now : null,
        lint: lintSegments(s.segments, policy, { isMadeWithAi: isAi }),
        attempt_count: 0,
        last_error: null,
        published: [],
        updated_at: now,
      });
    }
  };
  await buildFor("acme", ACME_DEMO_POLICY, "demo", ACME_SAMPLES);
  await buildFor("atelier", ATELIER_DEMO_POLICY, "atdemo", ATELIER_SAMPLES);
  return out;
}
