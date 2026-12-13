import type { BrandPolicy } from "../src/core/policy";
import type { InsightsPort } from "../src/services/insights";
import type { ThreadsPort } from "../src/services/publisher";
import type { MediaInsights, UserInsights, UserThreadItem } from "../src/threads/client";

export const ACME_POLICY: BrandPolicy = {
  brand_id: "acme",
  display_name: "Acme",
  timezone: "Asia/Hong_Kong",
  slots: ["08:30", "12:30", "19:30", "21:30"],
  max_posts_per_day: 5,
  primary_post_max_links: 0,
  reply_link_allowed_domains: ["acme.example.com"],
  forbidden_link_domains: ["pages.dev", "workers.dev"],
  banned_terms: ["game-changer"],
  require_ai_label: false,
};

/** Scriptable fake of the Threads API. Text read-back echoes what was posted unless overridden. */
export class FakeThreads implements ThreadsPort, InsightsPort {
  calls: { op: string; args: unknown }[] = [];
  private seq = 0;
  private containers = new Map<string, { text?: string; statusSeq: string[] }>();
  private media = new Map<string, string>();
  /** Hooks for scenario control. */
  failPublishAt: { call: number; status: number } | null = null;
  readbackTransform: (t: string) => string = (t) => t;
  statusSeq: string[] = ["FINISHED"];
  insightsByMedia = new Map<string, MediaInsights | Error>();
  userThreads: UserThreadItem[] = [];
  userInsights: UserInsights = { followers_count: null, views: null, clicks: null };
  private publishCount = 0;

  async createContainer(userId: string, _token: string, p: Parameters<ThreadsPort["createContainer"]>[2]) {
    const id = `c${++this.seq}`;
    this.calls.push({ op: "create", args: { userId, ...p } });
    this.containers.set(id, { text: p.text, statusSeq: [...this.statusSeq] });
    return id;
  }
  async containerStatus(containerId: string) {
    const c = this.containers.get(containerId);
    const status = (c && c.statusSeq.length > 1 ? c.statusSeq.shift() : c?.statusSeq[0]) ?? "ERROR";
    return { status: status as "FINISHED" };
  }
  async publish(userId: string, _token: string, creationId: string) {
    this.publishCount++;
    if (this.failPublishAt && this.failPublishAt.call === this.publishCount) {
      const { ThreadsApiError } = await import("../src/threads/client");
      const s = this.failPublishAt.status;
      throw new ThreadsApiError(`HTTP ${s}`, s, s === 429 || s >= 500, null);
    }
    const id = `m${++this.seq}`;
    this.calls.push({ op: "publish", args: { userId, creationId } });
    this.media.set(id, this.containers.get(creationId)?.text ?? "");
    return id;
  }
  async getMedia(mediaId: string) {
    return { id: mediaId, text: this.readbackTransform(this.media.get(mediaId) ?? ""), permalink: `https://threads.com/p/${mediaId}` };
  }
  async getMediaInsights(mediaId: string): Promise<MediaInsights> {
    this.calls.push({ op: "insights", args: { mediaId } });
    const entry = this.insightsByMedia.get(mediaId);
    if (entry instanceof Error) throw entry;
    return entry ?? { views: 0, likes: 0, replies: 0, reposts: 0, quotes: 0, shares: 0 };
  }
  async listUserThreads(userId: string): Promise<UserThreadItem[]> {
    this.calls.push({ op: "list_threads", args: { userId } });
    return this.userThreads.filter((it) => it.media_type !== "REPOST_FACADE");
  }
  async getUserInsights(userId: string): Promise<UserInsights> {
    this.calls.push({ op: "user_insights", args: { userId } });
    return { ...this.userInsights };
  }
  creates() {
    return this.calls.filter((c) => c.op === "create").map((c) => c.args as Record<string, unknown>);
  }
}
