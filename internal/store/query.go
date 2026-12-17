// Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor

package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
)

func (s *Store) Collector(ctx context.Context, id string) (CollectorRecord, bool, error) {
	return collectorRecord(ctx, s.maintenanceView.db, id, true)
}

// CollectorHostname returns a collector's hostname from an in-memory cache populated on miss and kept
// up to date by RegisterCollector/EnsureCollector, eliminating millions of writer-DB reads per day.
func (s *Store) CollectorHostname(ctx context.Context, id string) (string, error) {
	s.hostnameMu.RLock()
	if name, ok := s.hostnames[id]; ok {
		s.hostnameMu.RUnlock()
		return name, nil
	}
	s.hostnameMu.RUnlock()

	rec, found, err := collectorRecord(ctx, s.maintenanceView.db, id, false)
	if err != nil {
		return "", err
	}
	if !found {
		return "", nil
	}
	s.hostnameMu.Lock()
	if s.hostnames == nil {
		s.hostnames = make(map[string]string)
	}
	s.hostnames[id] = rec.Hostname
	s.hostnameMu.Unlock()
	return rec.Hostname, nil
}

func (v *View) Collector(ctx context.Context, id string) (CollectorRecord, bool, error) {
	return collectorRecord(ctx, v.db, id, v.cacheStats)
}

func collectorRecord(ctx context.Context, db *sql.DB, id string, cache bool) (CollectorRecord, bool, error) {
	record, err := scanCollector(db.QueryRowContext(ctx, "SELECT "+collectorColumns(cache)+" FROM collectors WHERE id=?", id))
	if errors.Is(err, sql.ErrNoRows) {
		return record, false, nil
	}
	if err != nil {
		return record, false, fmt.Errorf("查询采集器信息失败：%w", err)
	}
	return record, true, nil
}

type TargetRecord struct {
	CollectorID string          `json:"collectorId"`
	TargetID    string          `json:"targetId"`
	TS          int64           `json:"ts"`
	State       string          `json:"state"`
	Detail      json.RawMessage `json:"detail"`
}

func (s *Store) CurrentTargets(ctx context.Context) ([]TargetRecord, error) {
	return currentTargets(ctx, s.maintenanceView.db)
}

func currentTargets(ctx context.Context, db *sql.DB) ([]TargetRecord, error) {
	// Loose index scan over (collector_id, target_id, ts) seeks each distinct pair once
	// instead of scanning every retained target_status row via GROUP BY.
	rows, err := db.QueryContext(ctx, `WITH RECURSIVE
cols(collector_id) AS (
  SELECT MIN(collector_id) FROM target_status
  UNION ALL
  SELECT (SELECT MIN(collector_id) FROM target_status WHERE collector_id > cols.collector_id)
  FROM cols WHERE collector_id IS NOT NULL
),
pairs(collector_id, target_id) AS (
  SELECT c.collector_id, (SELECT MIN(target_id) FROM target_status WHERE collector_id = c.collector_id)
  FROM cols c WHERE c.collector_id IS NOT NULL
  UNION ALL
  SELECT p.collector_id, (SELECT MIN(target_id) FROM target_status WHERE collector_id = p.collector_id AND target_id > p.target_id)
  FROM pairs p WHERE p.target_id IS NOT NULL
)
SELECT t.collector_id, t.target_id, t.ts, t.state, t.detail
FROM pairs p
JOIN target_status t
  ON t.collector_id = p.collector_id
 AND t.target_id = p.target_id
 AND t.ts = (SELECT MAX(ts) FROM target_status WHERE collector_id = p.collector_id AND target_id = p.target_id)
WHERE p.target_id IS NOT NULL
ORDER BY t.collector_id, t.target_id`)
	if err != nil {
		return nil, fmt.Errorf("查询当前目标状态失败：%w", err)
	}
	defer rows.Close()
	result := make([]TargetRecord, 0)
	for rows.Next() {
		var row TargetRecord
		var detail string
		if err := rows.Scan(&row.CollectorID, &row.TargetID, &row.TS, &row.State, &detail); err != nil {
			return nil, fmt.Errorf("读取当前目标状态失败：%w", err)
		}
		row.Detail = json.RawMessage(detail)
		result = append(result, row)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("遍历目标状态失败：%w", err)
	}
	return result, nil
}
