/** Sample week for the offline demo. Content is illustrative only. */
import { canonicalPostHash, type Segment } from "../core/hash";
import { lintSegments } from "../core/lint";
import type { BrandPolicy } from "../core/policy";
import { slotToUtcIso } from "../core/schedule";
import { defaultWeekStart } from "./week";
import type { Post, Status } from "./api";

export const STREETCOMP_DEMO_POLICY: BrandPolicy = {
  brand_id: "streetcomp",
  display_name: "Streetcomp",
  timezone: "Asia/Hong_Kong",
  slots: ["08:30", "12:30", "19:30", "21:30"],
  max_posts_per_day: 5,
  primary_post_max_links: 0,
  reply_link_allowed_domains: ["streetcomp.hk"],
  forbidden_link_domains: ["pages.dev", "workers.dev"],
  banned_terms: ["保證回報", "guaranteed returns"],
  require_ai_label: false,
};

const SAMPLES: { day: number; slot: string; status?: Status; segments: Segment[]; ai?: boolean; topic?: string }[] = [
  {
    day: 0,
    slot: "08:30",
    topic: "打工仔",
    segments: [
      {
        text: "收到 offer 先唔好急住簽。\n\n三樣嘢一定要問清楚：\n\n1️⃣ 底薪定總包？花紅係咪保證？\n2️⃣ 強積金有冇額外供款？\n3️⃣ 試用期幾耐，通知期幾耐？\n\n問清楚先，唔好因為「唔好意思問」蝕咗成年。",
        media: [],
      },
      { text: "完整 offer 檢查清單 👉 https://streetcomp.hk/offer-checklist", media: [] },
    ],
  },
  {
    day: 0,
    slot: "19:30",
    segments: [
      {
        text: "**HR 話「我哋公司福利好好」嘅時候，你應該點問？**\n首先要知道福利同人工係兩回事。好多公司會用福利去合理化較低嘅底薪，例如醫療保險、牙科、年假日數、進修資助。你要逐樣折算返做現金價值，再同市場價比較。咁先至知道個 package 其實值幾多。唔好俾「福利好」三個字蒙蔽咗，因為最後交租交稅都係靠底薪。下次 HR 再講福利，直接問佢：「呢個福利折現值幾多？」如果佢答唔到，你就知道點做。記住，談判籌碼喺你簽約之前最大，簽咗之後就冇得返轉頭。",
        media: [],
      },
      { text: "折算工具：https://streetcomp.hk/benefits", media: [] },
    ],
  },
  {
    day: 1,
    slot: "12:30",
    segments: [
      { text: "轉工加幅幾多先算合理？\n\n我哋睇咗 300 份匿名 offer：\n\n中位數係 15%。\n\n低過 10%，值得再傾。", media: [] },
      { text: "詳細數據：[待主席填入自有品牌網域，如 streetcomp.hk]", media: [] },
    ],
  },
  {
    day: 2,
    slot: "08:30",
    segments: [{ text: "今日嘅薪酬報告已經出咗，即刻睇 streetcomp.hk/report 🔥\n\n你嘅人工跑贏定跑輸大市？", media: [] }],
  },
  {
    day: 3,
    slot: "21:30",
    status: "APPROVED",
    segments: [
      { text: "夜晚諗下：\n\n你上一次主動同老細傾人工，係幾時？\n\n留言講下 👇", media: [] },
    ],
  },
  {
    day: 4,
    slot: "12:30",
    ai: true,
    segments: [
      {
        text: "同一份工，三個行業嘅人工差幾遠？\n\n📊 睇圖 →",
        media: [
          { sha256: "a".repeat(64), ext: "png", alt_text: "Salary by industry: finance" },
          { sha256: "b".repeat(64), ext: "png", alt_text: "Salary by industry: tech" },
          { sha256: "c".repeat(64), ext: "png" },
        ],
      },
    ],
  },
];

export const SPLITQUOTE_DEMO_POLICY: BrandPolicy = {
  brand_id: "splitquote",
  display_name: "拆價王 SplitQuote HK",
  timezone: "Asia/Hong_Kong",
  slots: ["08:30", "09:30", "12:30", "19:30", "21:30"],
  max_posts_per_day: 3,
  primary_post_max_links: 0,
  reply_link_allowed_domains: ["splitquote-hk.pages.dev"],
  forbidden_link_domains: ["splitquote.pages.dev", "workers.dev"],
  banned_terms: ["AI 審單", "保證升值"],
  require_ai_label: false,
};

const SPLITQUOTE_SAMPLES: { day: number; slot: string; status?: Status; segments: Segment[]; ai?: boolean; topic?: string }[] = [
  {
    day: 0,
    slot: "08:30",
    topic: "香港裝修",
    segments: [
      {
        text: "消委會神秘顧客實測 62% 裝修報價單無列明細項，簽完「全屋清拆連泥頭 HK$18,000」先知漏咗 3 行字，中途被追收多 HK$24,000！",
        media: [{ sha256: "d".repeat(64), ext: "jpg", alt_text: "裝修報價單細項拆解與後加單防伏清單" }],
      },
      { text: "開工前貼上報價單 3 秒照出隱藏加價位：https://splitquote-hk.pages.dev/?src=demo#xray", media: [] },
    ],
  },
  {
    day: 1,
    slot: "19:30",
    status: "APPROVED",
    topic: "寵物租樓",
    segments: [
      {
        text: "業主肯喺租約寫明准養狗 ≠ 養得！大廈公契（DMC）法律地位永遠凌駕私人租約，落訂前必加「因公契禁養可無條件退租退按」條款。",
        media: [{ sha256: "e".repeat(64), ext: "jpg", alt_text: "香港屋苑走廊寵物租務公契案例實錄" }],
      },
      { text: "免費單據私隱遮蓋與拆價工具：https://splitquote-hk.pages.dev/?src=demo#redact", media: [] },
    ],
  },
];

export async function demoPosts(): Promise<Post[]> {
  const monday = new Date(`${defaultWeekStart("Asia/Hong_Kong")}T00:00:00Z`);
  const out: Post[] = [];
  const buildFor = async (
    brandId: string,
    policy: BrandPolicy,
    prefix: string,
    list: { day: number; slot: string; status?: Status; segments: Segment[]; ai?: boolean; topic?: string }[],
  ) => {
    for (const [i, s] of list.entries()) {
      const day = new Date(monday);
      day.setUTCDate(day.getUTCDate() + s.day);
      const scheduled = slotToUtcIso(day.toISOString().slice(0, 10), s.slot, "Asia/Hong_Kong");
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
        approved_by: approved ? "you@example.com" : null,
        approved_at: approved ? now : null,
        lint: lintSegments(s.segments, policy, { isMadeWithAi: isAi }),
        attempt_count: 0,
        last_error: null,
        published: [],
        updated_at: now,
      });
    }
  };
  await buildFor("streetcomp", STREETCOMP_DEMO_POLICY, "demo", SAMPLES);
  await buildFor("splitquote", SPLITQUOTE_DEMO_POLICY, "sqdemo", SPLITQUOTE_SAMPLES);
  return out;
}

