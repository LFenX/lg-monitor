-- Indexes for bounded maintenance cleanup queries without adding tables or views.
CREATE INDEX IF NOT EXISTS rollup_state_level_time ON rollup_state(level, finalized, ts);
CREATE INDEX IF NOT EXISTS rollup_state_time ON rollup_state(ts);
CREATE INDEX IF NOT EXISTS job_events_received_at ON job_events(received_at);
CREATE INDEX IF NOT EXISTS collector_events_time ON collector_events(ts);
