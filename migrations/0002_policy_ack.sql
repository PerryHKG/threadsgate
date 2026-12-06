-- Policy changes require human acknowledgement (closes "maker edits the checker's rulebook").
-- The active policy (policy_json / policy_sha256) only changes when an approver accepts a
-- pending proposal. Approvals are blocked while the active policy is unacknowledged.

ALTER TABLE brands ADD COLUMN pending_policy_json   TEXT;
ALTER TABLE brands ADD COLUMN pending_policy_sha256 TEXT;
ALTER TABLE brands ADD COLUMN pending_since         TEXT;
ALTER TABLE brands ADD COLUMN policy_acked_by       TEXT;
ALTER TABLE brands ADD COLUMN policy_acked_at       TEXT;
