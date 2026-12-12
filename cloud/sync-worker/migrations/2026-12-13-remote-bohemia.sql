-- Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor
-- Additive D1 migration for cross-device remote Bohemia (Codex) job relay.
-- Apply remote: wrangler d1 execute lgmon-sync --remote -c wrangler.local.toml --file=./migrations/2026-12-13-remote-bohemia.sql

CREATE TABLE IF NOT EXISTS assistant_jobs (
  id               TEXT PRIMARY KEY,
  user_id          TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  from_device_id   TEXT NOT NULL,
  target_device_id TEXT NOT NULL,
  status           TEXT NOT NULL,
  request_json     TEXT NOT NULL,
  cancel_requested INTEGER NOT NULL DEFAULT 0,
  last_seq         INTEGER NOT NULL DEFAULT 0,
  error_msg        TEXT NOT NULL DEFAULT '',
  created_at       INTEGER NOT NULL,
  updated_at       INTEGER NOT NULL,
  expires_at       INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_assistant_jobs_target
  ON assistant_jobs (user_id, target_device_id, status, created_at);

CREATE INDEX IF NOT EXISTS idx_assistant_jobs_expires
  ON assistant_jobs (expires_at);

CREATE TABLE IF NOT EXISTS assistant_job_events (
  job_id     TEXT NOT NULL REFERENCES assistant_jobs(id) ON DELETE CASCADE,
  seq        INTEGER NOT NULL,
  event      TEXT NOT NULL,
  data_json  TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (job_id, seq)
);

CREATE TABLE IF NOT EXISTS assistant_job_approvals (
  job_id      TEXT NOT NULL REFERENCES assistant_jobs(id) ON DELETE CASCADE,
  approval_id TEXT NOT NULL,
  approved    INTEGER NOT NULL,
  scope       TEXT NOT NULL DEFAULT '',
  decided_at  INTEGER NOT NULL,
  PRIMARY KEY (job_id, approval_id)
);
