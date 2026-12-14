-- Performance indexes for maintenance cleanup, pause catch-up, eventlog archiving, and latest probe lookup.
-- Adds indexes only (no new tables or views).
CREATE INDEX IF NOT EXISTS notifications_time ON notifications(ts);
CREATE INDEX IF NOT EXISTS notification_events_time ON notification_events(ts);
CREATE INDEX IF NOT EXISTS alerts_state_started ON alerts(state, started_at);
CREATE INDEX IF NOT EXISTS alert_groups_flapping_changed ON alert_groups(flapping, changed_at);
CREATE INDEX IF NOT EXISTS operation_requests_finished ON operation_requests(finished_at) WHERE finished_at > 0;
CREATE INDEX IF NOT EXISTS eventlog_matches_time ON eventlog_matches(ts);
CREATE INDEX IF NOT EXISTS notification_events_resume_pending ON notification_events(resume_pause_id) WHERE resume_pause_id != '' AND completed_at IS NULL;
CREATE INDEX IF NOT EXISTS notification_pauses_pending_resume ON notification_pauses(ended_at, resumed_at) WHERE resumed_at IS NULL;
CREATE INDEX IF NOT EXISTS inventory_snapshots_time ON inventory_snapshots(ts);
CREATE INDEX IF NOT EXISTS task_status_time ON task_status(ts);
CREATE INDEX IF NOT EXISTS metric_minute_source_ts ON metric_minute(source_table, ts);
CREATE INDEX IF NOT EXISTS probe_minute_ts ON probe_minute(ts);
