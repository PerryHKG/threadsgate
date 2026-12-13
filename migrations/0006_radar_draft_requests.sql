-- Human-to-Maker two-way Radar draft request queue.
-- Human approvers can tap "+ Request Draft" on any watching/parked Radar topic
-- (or submit a custom topic) inside the threadsgate UI; the upstream Maker agent
-- polls PENDING requests, generates drafts via threadsgate-studio, and marks
-- each request FULFILLED with the resulting post_id.

CREATE TABLE IF NOT EXISTS radar_draft_requests (
  id                TEXT PRIMARY KEY,
  brand_id          TEXT NOT NULL REFERENCES brands(id),
  radar_run_id      TEXT,
  topic_title       TEXT NOT NULL,
  angle             TEXT NOT NULL DEFAULT '',
  market            TEXT,
  source_name       TEXT,
  source_url        TEXT,
  published_at      TEXT,
  human_note        TEXT,
  status            TEXT NOT NULL DEFAULT 'PENDING',
  requested_by      TEXT NOT NULL,
  requested_at      TEXT NOT NULL,
  fulfilled_post_id TEXT,
  fulfilled_at      TEXT
);

CREATE INDEX IF NOT EXISTS idx_radar_req_brand_status
  ON radar_draft_requests (brand_id, status, requested_at DESC);
