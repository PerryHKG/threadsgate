-- Control Tower schema:
-- 1. Full-account Threads post monitoring (native + threadsgate-managed, isolated from Maker-Checker `posts` audit ledger).
-- 2. Account-level Threads profile insights (followers, 30d profile views & link clicks).
-- 3. ThreadsRadar topic intelligence feed (read-only visibility into upstream radar runs).
-- 4. Brand-agnostic Website Traffic & Conversion Funnel snapshots + optional human-configured encrypted pull connector.

ALTER TABLE brands ADD COLUMN web_analytics_url TEXT;
ALTER TABLE brands ADD COLUMN web_analytics_token_ciphertext TEXT;
ALTER TABLE brands ADD COLUMN web_analytics_token_iv TEXT;

CREATE TABLE IF NOT EXISTS account_posts (
  brand_id TEXT NOT NULL REFERENCES brands(id),
  media_id TEXT NOT NULL,
  managed_post_id TEXT,
  source TEXT NOT NULL CHECK (source IN ('threadsgate', 'native')),
  media_type TEXT,
  text TEXT NOT NULL DEFAULT '',
  topic_tag TEXT,
  permalink TEXT,
  published_at TEXT NOT NULL,
  insights_json TEXT,
  insights_updated_at TEXT,
  synced_at TEXT NOT NULL,
  PRIMARY KEY (brand_id, media_id)
);

CREATE INDEX IF NOT EXISTS idx_account_posts_brand_pub
  ON account_posts (brand_id, published_at DESC);

CREATE TABLE IF NOT EXISTS account_profiles (
  brand_id TEXT PRIMARY KEY REFERENCES brands(id),
  followers_count INTEGER,
  profile_views_30d INTEGER,
  link_clicks_30d INTEGER,
  raw_json TEXT,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS radar_runs (
  id TEXT PRIMARY KEY,
  brand_id TEXT NOT NULL REFERENCES brands(id),
  run_at TEXT NOT NULL,
  market TEXT,
  summary TEXT,
  topics_json TEXT NOT NULL,
  candidate_group TEXT,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_radar_runs_brand_time
  ON radar_runs (brand_id, run_at DESC);

CREATE TABLE IF NOT EXISTS web_analytics_snapshots (
  brand_id TEXT NOT NULL REFERENCES brands(id),
  window_days INTEGER NOT NULL,
  site_url TEXT,
  source_mode TEXT NOT NULL CHECK (source_mode IN ('pull', 'push')),
  payload_json TEXT NOT NULL,
  fetched_at TEXT NOT NULL,
  error TEXT,
  PRIMARY KEY (brand_id, window_days)
);
