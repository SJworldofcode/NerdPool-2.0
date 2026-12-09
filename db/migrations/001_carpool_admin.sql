-- Per-carpool admin flag. Safe to run more than once.
-- Already applied to production on 2026-12-09 (manual).
ALTER TABLE carpool_memberships ADD COLUMN IF NOT EXISTS is_admin boolean NOT NULL DEFAULT false;
