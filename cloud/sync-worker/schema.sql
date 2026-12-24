-- Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor
-- Cloudflare D1 schema for lgmon multi-device cloud sync (sync.lfen.ink).
-- Apply locally:  wrangler d1 execute lgmon-sync --local  --file=./schema.sql
-- Apply remote:   wrangler d1 execute lgmon-sync --remote --file=./schema.sql

CREATE TABLE IF NOT EXISTS users (
  id             TEXT PRIMARY KEY,
  email          TEXT NOT NULL UNIQUE,
  password_hash  TEXT,
  password_salt  TEXT,
  -- Monotonic per-user change counter; clients pull with since=<last seq seen>.
  sync_seq       INTEGER NOT NULL DEFAULT 0,
  created_at     INTEGER NOT NULL,
  updated_at     INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS otp_codes (
  id          TEXT PRIMARY KEY,
  email       TEXT NOT NULL,
  purpose     TEXT NOT NULL DEFAULT 'login', -- 'register' | 'login' | 'reset'
  code_hash   TEXT NOT NULL,
  salt        TEXT NOT NULL,
  attempts    INTEGER NOT NULL DEFAULT 0,
  expires_at  INTEGER NOT NULL,
  used_at     INTEGER,
  created_at  INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_otp_email_created ON otp_codes (email, created_at DESC);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash  TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  device_id   TEXT NOT NULL,
  created_at  INTEGER NOT NULL,
  last_seen   INTEGER NOT NULL,
  expires_at  INTEGER NOT NULL,
  -- 0: the device asked to be signed out when it restarts, so the session is only kept for days.
  remember    INTEGER NOT NULL DEFAULT 1
);

CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions (user_id);
CREATE INDEX IF NOT EXISTS idx_sessions_device ON sessions (user_id, device_id);

-- One row per bound device (UPSERT only; no time-series history accumulates in D1).
CREATE TABLE IF NOT EXISTS devices (
  user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  device_id   TEXT NOT NULL,
  name        TEXT NOT NULL,
  avatar      TEXT NOT NULL DEFAULT '',
  os          TEXT NOT NULL DEFAULT '',
  version     TEXT NOT NULL DEFAULT '',
  meta_hash   TEXT NOT NULL DEFAULT '',
  meta_json   TEXT NOT NULL DEFAULT '',
  meta_seq    INTEGER NOT NULL DEFAULT 0,
  state_hash  TEXT NOT NULL DEFAULT '',
  state_json  TEXT NOT NULL DEFAULT '',
  state_seq   INTEGER NOT NULL DEFAULT 0,
  seq         INTEGER NOT NULL DEFAULT 0,
  last_seen   INTEGER NOT NULL,
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL,
  -- Hash that stays the same for one computer; finds its record again when it lost its device ID.
  machine     TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (user_id, device_id)
);

CREATE INDEX IF NOT EXISTS idx_devices_user_seq ON devices (user_id, seq);
CREATE INDEX IF NOT EXISTS idx_devices_user_snapshot ON devices (user_id, created_at, device_id, seq, last_seen);

-- Incremental service Markdown docs, uploaded only when content hash changes and fetched on demand.
CREATE TABLE IF NOT EXISTS device_docs (
  user_id     TEXT NOT NULL,
  device_id   TEXT NOT NULL,
  monitor_id  TEXT NOT NULL,
  doc_hash    TEXT NOT NULL,
  markdown    TEXT NOT NULL,
  updated_at  INTEGER NOT NULL,
  PRIMARY KEY (user_id, device_id, monitor_id),
  FOREIGN KEY (user_id, device_id) REFERENCES devices(user_id, device_id) ON DELETE CASCADE
);

-- Incremental batch job daily records (30-day JobDays), uploaded only when job hash changes and fetched on demand.
CREATE TABLE IF NOT EXISTS device_jobs (
  user_id      TEXT NOT NULL,
  device_id    TEXT NOT NULL,
  monitor_id   TEXT NOT NULL,
  job_hash     TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  updated_at   INTEGER NOT NULL,
  PRIMARY KEY (user_id, device_id, monitor_id),
  FOREIGN KEY (user_id, device_id) REFERENCES devices(user_id, device_id) ON DELETE CASCADE
);

-- Lightweight rate-limit buckets for OTP sends and password attempts.
CREATE TABLE IF NOT EXISTS rate_limits (
  bucket      TEXT PRIMARY KEY,
  count       INTEGER NOT NULL,
  window_end  INTEGER NOT NULL
);

-- Ephemeral cross-device Bohemia (Codex) job relay queues; strictly scoped per user_id and pruned by TTL.
CREATE TABLE IF NOT EXISTS assistant_jobs (
  id               TEXT PRIMARY KEY,
  user_id          TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  from_device_id   TEXT NOT NULL,
  target_device_id TEXT NOT NULL,
  status           TEXT NOT NULL, -- 'queued' | 'running' | 'done' | 'error' | 'cancelled'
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
