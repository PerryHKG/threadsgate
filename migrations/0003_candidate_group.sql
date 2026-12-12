-- Pick 1 of N candidate groups (e.g. ThreadsRadar generating 3 candidate angles for one slot)
-- plus an optional reviewer_note (cited sources / calculation inputs shown to the human checker,
-- never published to Threads and excluded from canonicalPostHash).

ALTER TABLE posts ADD COLUMN candidate_group TEXT;
ALTER TABLE posts ADD COLUMN reviewer_note   TEXT;

CREATE INDEX IF NOT EXISTS idx_posts_candidate_group ON posts (brand_id, candidate_group);
