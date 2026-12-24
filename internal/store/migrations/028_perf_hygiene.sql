-- @column collector_inbox.gap_from Start sequence of a data-gap record, or zero for normal messages.

-- Fix silent index name collision with notifications_time(alert_id, ts) from 001_initial.sql.
CREATE INDEX IF NOT EXISTS notifications_ts ON notifications(ts);

-- Add missing alerts and probe rollup range indexes.
CREATE INDEX IF NOT EXISTS alerts_started_at ON alerts(started_at);
CREATE INDEX IF NOT EXISTS alerts_target_started ON alerts(target_id, started_at);
CREATE INDEX IF NOT EXISTS probe_minute_target_ts ON probe_minute(collector_id, target_id, ts, probe);
CREATE INDEX IF NOT EXISTS probe_hour_target_ts ON probe_hour(collector_id, target_id, ts, probe);

-- Drop exact duplicate and strict-prefix redundant indexes.
DROP INDEX IF EXISTS metric_minute_source_ts;
DROP INDEX IF EXISTS probe_minute_ts;
DROP INDEX IF EXISTS probe_results_target_time;
DROP INDEX IF EXISTS alerts_state;

-- Store gap_from directly on collector_inbox to avoid JSON unmarshaling in CompleteIngressBatch.
ALTER TABLE collector_inbox ADD COLUMN gap_from INTEGER NOT NULL DEFAULT 0;

-- Upgrade dashboard views to loose index scans over existing composite/partial indexes.
DROP VIEW IF EXISTS v_target_current;
CREATE VIEW v_target_current AS
WITH RECURSIVE
__lgmon_v_target_current_cols(collector_id) AS (
  SELECT MIN(collector_id) FROM target_status
  UNION ALL
  SELECT (SELECT MIN(collector_id) FROM target_status WHERE collector_id > __lgmon_v_target_current_cols.collector_id)
  FROM __lgmon_v_target_current_cols WHERE collector_id IS NOT NULL
),
__lgmon_v_target_current_pairs(collector_id, target_id) AS (
  SELECT c.collector_id, (SELECT MIN(target_id) FROM target_status WHERE collector_id = c.collector_id)
  FROM __lgmon_v_target_current_cols c WHERE c.collector_id IS NOT NULL
  UNION ALL
  SELECT p.collector_id, (SELECT MIN(target_id) FROM target_status WHERE collector_id = p.collector_id AND target_id > p.target_id)
  FROM __lgmon_v_target_current_pairs p WHERE p.target_id IS NOT NULL
)
SELECT t.collector_id, t.target_id, t.ts, t.state, t.detail
FROM __lgmon_v_target_current_pairs p
JOIN target_status t
  ON t.collector_id = p.collector_id
 AND t.target_id = p.target_id
 AND t.ts = (SELECT MAX(ts) FROM target_status WHERE collector_id = p.collector_id AND target_id = p.target_id)
WHERE p.target_id IS NOT NULL;

DROP VIEW IF EXISTS v_probe_certificates;
CREATE VIEW v_probe_certificates AS
WITH RECURSIVE
__lgmon_v_probe_certificates_cols(collector_id) AS (
  SELECT MIN(collector_id) FROM probe_results WHERE tls_not_after IS NOT NULL
  UNION ALL
  SELECT (SELECT MIN(collector_id) FROM probe_results WHERE tls_not_after IS NOT NULL AND collector_id > __lgmon_v_probe_certificates_cols.collector_id)
  FROM __lgmon_v_probe_certificates_cols WHERE collector_id IS NOT NULL
),
__lgmon_v_probe_certificates_targets(collector_id, target_id) AS (
  SELECT c.collector_id, (SELECT MIN(target_id) FROM probe_results WHERE tls_not_after IS NOT NULL AND collector_id = c.collector_id)
  FROM __lgmon_v_probe_certificates_cols c WHERE c.collector_id IS NOT NULL
  UNION ALL
  SELECT t.collector_id, (SELECT MIN(target_id) FROM probe_results WHERE tls_not_after IS NOT NULL AND collector_id = t.collector_id AND target_id > t.target_id)
  FROM __lgmon_v_probe_certificates_targets t WHERE t.target_id IS NOT NULL
),
__lgmon_v_probe_certificates_probes(collector_id, target_id, probe) AS (
  SELECT t.collector_id, t.target_id, (SELECT MIN(probe) FROM probe_results WHERE tls_not_after IS NOT NULL AND collector_id = t.collector_id AND target_id = t.target_id)
  FROM __lgmon_v_probe_certificates_targets t WHERE t.target_id IS NOT NULL
  UNION ALL
  SELECT cp.collector_id, cp.target_id, (SELECT MIN(probe) FROM probe_results WHERE tls_not_after IS NOT NULL AND collector_id = cp.collector_id AND target_id = cp.target_id AND probe > cp.probe)
  FROM __lgmon_v_probe_certificates_probes cp WHERE cp.probe IS NOT NULL
),
__lgmon_v_probe_certificates_latest(rid) AS (
  SELECT (
    SELECT p.rowid FROM probe_results p
    WHERE p.tls_not_after IS NOT NULL
      AND p.collector_id = cp.collector_id
      AND p.target_id = cp.target_id
      AND p.probe = cp.probe
    ORDER BY p.ts DESC, p.rowid DESC
    LIMIT 1
  )
  FROM __lgmon_v_probe_certificates_probes cp WHERE cp.probe IS NOT NULL
)
SELECT p.collector_id, p.target_id, p.probe, p.ts, p.tls_not_after, p.tls_subject
FROM __lgmon_v_probe_certificates_latest l
JOIN probe_results p ON p.rowid = l.rid
WHERE l.rid IS NOT NULL;
