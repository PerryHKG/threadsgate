-- Official Meta Threads post-level insights cache (views, likes, replies, reposts, quotes, shares)
-- Refreshed automatically by scheduled cron and on-demand by human approvers.

ALTER TABLE posts ADD COLUMN insights_json TEXT;
ALTER TABLE posts ADD COLUMN insights_updated_at TEXT;

CREATE INDEX IF NOT EXISTS idx_posts_insights ON posts (brand_id, status, insights_updated_at);
