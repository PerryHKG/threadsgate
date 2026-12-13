/**
 * ThreadsRadar topic intelligence ledger.
 * Upstream maker agents (e.g. ThreadsRadar) post discovered news/social signals here
 * alongside Pick-1-of-N drafts so human approvers can inspect why each topic was picked
 * or skipped right inside the threadsgate header's Radar tab.
 */
import type { Principal } from "../lib/auth";
import type { RadarRunRow, Store } from "../store";
import { HttpError } from "./posts";

export type RadarTopicStatus = "drafted" | "skipped_dup" | "parked" | "watching";

export interface RadarTopic {
  title: string;
  angle: string;
  market: string | null;
  source_name: string | null;
  source_url: string | null;
  published_at: string | null;
  heat_score: number | null;
  status: RadarTopicStatus;
  reason: string | null;
  post_id: string | null;
  candidate_group: string | null;
}

export interface RadarRunView {
  id: string;
  brand_id: string;
  run_at: string;
  market: string | null;
  summary: string | null;
  candidate_group: string | null;
  topics: RadarTopic[];
  created_by: string;
  created_at: string;
}

const VALID_STATUSES = new Set<RadarTopicStatus>(["drafted", "skipped_dup", "parked", "watching"]);

function cleanStr(v: unknown, max: number): string | null {
  if (typeof v !== "string") return null;
  const t = v.trim();
  return t.length ? t.slice(0, max) : null;
}

function cleanHttpUrl(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const t = v.trim();
  if (!t) return null;
  try {
    const u = new URL(t);
    if (u.protocol !== "https:" && u.protocol !== "http:") return null;
    return u.toString().slice(0, 500);
  } catch {
    return null;
  }
}

export function validateRadarTopics(raw: unknown): RadarTopic[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new HttpError(400, "BAD_TOPICS", "topics must be a non-empty array");
  }
  if (raw.length > 30) {
    throw new HttpError(400, "TOO_MANY_TOPICS", "at most 30 topics per radar run");
  }
  const out: RadarTopic[] = [];
  for (let i = 0; i < raw.length; i++) {
    const item = raw[i] as Record<string, unknown> | null;
    if (!item || typeof item !== "object") {
      throw new HttpError(400, "BAD_TOPIC", `topics[${i}] must be an object`);
    }
    const title = cleanStr(item.title, 200);
    if (!title) throw new HttpError(400, "BAD_TOPIC", `topics[${i}].title is required`);
    const statusRaw = typeof item.status === "string" ? item.status.trim() : "watching";
    const status: RadarTopicStatus = VALID_STATUSES.has(statusRaw as RadarTopicStatus)
      ? (statusRaw as RadarTopicStatus)
      : "watching";
    const heatRaw = item.heat_score;
    const heat_score =
      typeof heatRaw === "number" && Number.isFinite(heatRaw)
        ? Math.min(100, Math.max(0, Math.round(heatRaw)))
        : null;
    out.push({
      title,
      angle: cleanStr(item.angle, 320) ?? "",
      market: cleanStr(item.market, 32),
      source_name: cleanStr(item.source_name, 80),
      source_url: cleanHttpUrl(item.source_url),
      published_at: cleanStr(item.published_at, 40),
      heat_score,
      status,
      reason: cleanStr(item.reason, 280),
      post_id: cleanStr(item.post_id, 64),
      candidate_group: cleanStr(item.candidate_group, 80),
    });
  }
  return out;
}

export function presentRadarRun(row: RadarRunRow): RadarRunView {
  let topics: RadarTopic[] = [];
  try {
    const parsed = JSON.parse(row.topics_json);
    if (Array.isArray(parsed)) topics = parsed as RadarTopic[];
  } catch {
    topics = [];
  }
  return {
    id: row.id,
    brand_id: row.brand_id,
    run_at: row.run_at,
    market: row.market,
    summary: row.summary,
    candidate_group: row.candidate_group,
    topics,
    created_by: row.created_by,
    created_at: row.created_at,
  };
}

export async function recordRadarRun(
  store: Store,
  principal: Principal,
  raw: unknown,
  now = new Date(),
): Promise<RadarRunView> {
  if (!raw || typeof raw !== "object") throw new HttpError(400, "BAD_RADAR_RUN", "body must be a JSON object");
  const r = raw as Record<string, unknown>;
  const brandId = cleanStr(r.brand_id, 64);
  if (!brandId) throw new HttpError(400, "BRAND_REQUIRED", "brand_id is required");
  const brand = await store.getBrand(brandId);
  if (!brand) throw new HttpError(404, "BRAND_NOT_FOUND", `brand ${brandId} not registered`);

  const topics = validateRadarTopics(r.topics);
  const at = now.toISOString();
  const runAtRaw = cleanStr(r.run_at, 40);
  const runAt = runAtRaw && !Number.isNaN(Date.parse(runAtRaw)) ? new Date(runAtRaw).toISOString() : at;
  const id = cleanStr(r.id, 64) ?? `rad_${crypto.randomUUID().replace(/-/g, "").slice(0, 20)}`;

  const actor = principal.kind === "human" ? principal.email : "agent";
  const row: RadarRunRow = {
    id,
    brand_id: brandId,
    run_at: runAt,
    market: cleanStr(r.market, 40),
    summary: cleanStr(r.summary, 400),
    topics_json: JSON.stringify(topics),
    candidate_group: cleanStr(r.candidate_group, 80),
    created_by: actor,
    created_at: at,
  };
  await store.insertRadarRun(row);
  await store.audit({
    brand_id: brandId,
    post_id: null,
    actor,
    action: "radar.run_recorded",
    detail: { run_id: id, market: row.market, topics: topics.length, candidate_group: row.candidate_group },
    at,
  });
  return presentRadarRun(row);
}

export async function listBrandRadarRuns(store: Store, brandId: string, limit = 10): Promise<RadarRunView[]> {
  const brand = await store.getBrand(brandId);
  if (!brand) throw new HttpError(404, "BRAND_NOT_FOUND", `brand ${brandId} not registered`);
  const clamped = Math.min(30, Math.max(1, Math.round(limit)));
  const rows = await store.listRadarRuns(brandId, clamped);
  return rows.map(presentRadarRun);
}
