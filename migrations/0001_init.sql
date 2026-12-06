-- threadsgate initial schema
-- All timestamps are ISO-8601 UTC strings.

CREATE TABLE IF NOT EXISTS brands (
  id                  TEXT PRIMARY KEY,           -- e.g. 'streetcomp'
  display_name        TEXT NOT NULL,
  timezone            TEXT NOT NULL,              -- IANA, e.g. 'Asia/Hong_Kong'
  policy_json         TEXT NOT NULL,              -- audit snapshot of brand `threads` policy
  policy_sha256       TEXT NOT NULL,
  threads_user_id     TEXT,
  threads_username    TEXT,
  token_ciphertext    TEXT,                       -- AES-GCM, base64
  token_iv            TEXT,                       -- base64
  token_expires_at    TEXT,
  token_refreshed_at  TEXT,
  created_at          TEXT NOT NULL,
  updated_at          TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS posts (
  id                TEXT PRIMARY KEY,
  brand_id          TEXT NOT NULL REFERENCES brands(id),
  batch_id          TEXT,
  scheduled_at      TEXT NOT NULL,
  status            TEXT NOT NULL CHECK (status IN (
                      'DRAFT','APPROVED','PUBLISHING','PUBLISHED',
                      'FAILED','RECONCILE_MISMATCH','REVOKED')),
  segments_json     TEXT NOT NULL,                -- [{text, media:[{sha256, ext, alt_text?}]}]
  is_made_with_ai   INTEGER NOT NULL DEFAULT 0,
  topic_tag         TEXT,
  content_sha256    TEXT NOT NULL,                -- hash of current canonical payload
  approved_sha256   TEXT,                         -- hash locked at approval
  approved_by       TEXT,
  approved_at       TEXT,
  lint_json         TEXT NOT NULL DEFAULT '[]',
  policy_sha256     TEXT NOT NULL,                -- brand policy used for lint
  attempt_count     INTEGER NOT NULL DEFAULT 0,
  last_error        TEXT,
  published_json    TEXT NOT NULL DEFAULT '[]',   -- [{segment, media_id, permalink, readback_sha256, match}]
  created_by        TEXT NOT NULL,
  created_at        TEXT NOT NULL,
  updated_at        TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_posts_due ON posts (status, scheduled_at);
CREATE INDEX IF NOT EXISTS idx_posts_brand ON posts (brand_id, scheduled_at);

CREATE TABLE IF NOT EXISTS audit_log (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  brand_id        TEXT,
  post_id         TEXT,
  actor           TEXT NOT NULL,                  -- 'agent' | human email | 'system:cron'
  action          TEXT NOT NULL,
  content_sha256  TEXT,
  detail_json     TEXT NOT NULL DEFAULT '{}',
  at              TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_audit_post ON audit_log (post_id, id);
