-- Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor
-- Additive D1 covering index for /v1/sync/snapshot ETag checks and device ordering.
-- Apply remote: wrangler d1 execute lgmon-sync --remote -c wrangler.local.toml --file=./migrations/2026-12-25-snapshot-index.sql

CREATE INDEX IF NOT EXISTS idx_devices_user_snapshot
  ON devices (user_id, created_at, device_id, seq, last_seen);
