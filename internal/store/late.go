// Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor

package store

import (
	"context"
	"database/sql"
	"fmt"
	"slices"
	"strings"

	"github.com/LFenX/lg-monitor/internal/pipeline"
)

func primaryTable(kind pipeline.Kind) string {
	switch kind {
	case pipeline.KindInventory:
		return "inventory_current"
	case pipeline.KindJobEvent:
		// Business history, kept by its own rule; never late.
		return "job_events"
	case pipeline.KindTargetStatus:
		return "target_status"
	case pipeline.KindProbeResult:
		return "probe_results"
	case pipeline.KindProcessSample:
		return "process_samples"
	case pipeline.KindSystemMetrics:
		return "system_metrics"
	case pipeline.KindServiceStatus:
		return "service_status"
	case pipeline.KindEventLog:
		return "eventlog_events"
	default:
		return "collector_events"
	}
}

func (o recordOperation) table() string {
	for _, name := range []string{"system_metrics", "disk_metrics", "network_metrics", "service_status", "script_metrics", "eventlog_events", "eventlog_matches", "collector_events"} {
		if strings.HasPrefix(o.query, "INSERT INTO "+name+"(") {
			return name
		}
	}
	return ""
}

type lateGroup struct{ collector, table string }
type lateCount struct{ count, first, last int64 }

func (s *Store) loadWatermarks(ctx context.Context, tx *sql.Tx) (map[string]int64, error) {
	s.watermarkMu.RLock()
	if s.watermarksLoaded {
		out := make(map[string]int64, len(s.watermarks))
		for k, v := range s.watermarks {
			out[k] = v
		}
		s.watermarkMu.RUnlock()
		return out, nil
	}
	s.watermarkMu.RUnlock()

	watermarks := map[string]int64{}
	rows, err := tx.QueryContext(ctx, `SELECT table_name,raw_complete_from FROM raw_watermarks`)
	if err != nil {
		return nil, fmt.Errorf("读取迟到采样完整起点失败：%w", err)
	}
	for rows.Next() {
		var table string
		var cutoff int64
		if err := rows.Scan(&table, &cutoff); err != nil {
			rows.Close()
			return nil, fmt.Errorf("读取完整起点字段失败：%w", err)
		}
		watermarks[table] = cutoff
	}
	err = rows.Err()
	rows.Close()
	if err != nil {
		return nil, fmt.Errorf("遍历完整起点失败：%w", err)
	}
	s.watermarkMu.Lock()
	s.watermarks = make(map[string]int64, len(watermarks))
	for k, v := range watermarks {
		s.watermarks[k] = v
	}
	s.watermarksLoaded = true
	s.watermarkMu.Unlock()
	return watermarks, nil
}

func (s *Store) advanceWatermark(table string, cutoff int64) {
	s.watermarkMu.Lock()
	if s.watermarks == nil {
		s.watermarks = make(map[string]int64)
	}
	if prev, ok := s.watermarks[table]; !ok || cutoff > prev {
		s.watermarks[table] = cutoff
	}
	s.watermarkMu.Unlock()
}

func (s *Store) appendRecords(ctx context.Context, tx *sql.Tx, batch []record, receivedAt int64) (int64, batchCommitInfo, error) {
	_, minHealthTS, info, err := s.appendRecordsChecked(ctx, tx, batch, receivedAt)
	return minHealthTS, info, err
}

func (s *Store) appendRecordsChecked(ctx context.Context, tx *sql.Tx, batch []record, receivedAt int64) ([]bool, int64, batchCommitInfo, error) {
	watermarks, err := s.loadWatermarks(ctx, tx)
	if err != nil {
		return nil, 0, batchCommitInfo{}, err
	}
	dropped := map[lateGroup]lateCount{}
	keep := func(row record, table string) bool {
		cutoff, known := watermarks[table]
		if !known || table == "service_status" || row.ts >= cutoff {
			return true
		}
		key := lateGroup{row.collector, table}
		value := dropped[key]
		if value.count == 0 {
			value.first, value.last = row.ts, row.ts
		}
		value.count++
		value.first, value.last = min(value.first, row.ts), max(value.last, row.ts)
		dropped[key] = value
		return false
	}
	filtered := slices.Clone(batch)
	accepted := make([]bool, len(batch))
	for i, row := range batch {
		table := primaryTable(row.kind)
		cutoff, known := watermarks[table]
		accepted[i] = !known || table == "service_status" || row.ts >= cutoff
		filtered[i].dropPrimary = !accepted[i]
		if row.kind == pipeline.KindEventLog || row.kind == pipeline.KindEventLogNotice {
			keep(row, table)
			if !accepted[i] {
				filtered[i].operations = nil
			}
			continue
		}
		if row.kind != pipeline.KindSystemMetrics && row.kind != pipeline.KindServiceStatus {
			keep(row, table)
		}
		filtered[i].operations = nil
		for _, operation := range row.operations {
			if operation.table() == "" {
				return nil, 0, batchCommitInfo{}, fmt.Errorf("采集写入没有登记来源表")
			}
			if keep(row, operation.table()) {
				filtered[i].operations = append(filtered[i].operations, operation)
			}
		}
	}
	commitInfo, err := s.appendFilteredRecords(ctx, tx, filtered, receivedAt, watermarks)
	if err != nil {
		return nil, 0, batchCommitInfo{}, err
	}
	var minHealthTS int64
	for _, row := range filtered {
		if row.dropPrimary {
			continue
		}
		if row.kind == pipeline.KindTargetStatus || row.kind == pipeline.KindProbeResult {
			if minHealthTS == 0 || row.ts < minHealthTS {
				minHealthTS = row.ts
			}
		}
	}
	keys := make([]lateGroup, 0, len(dropped))
	for key := range dropped {
		keys = append(keys, key)
	}
	slices.SortFunc(keys, func(a, b lateGroup) int {
		if a.collector != b.collector {
			return strings.Compare(a.collector, b.collector)
		}
		return strings.Compare(a.table, b.table)
	})
	for _, key := range keys {
		value := dropped[key]
		// Negative audit IDs cannot collide with positive transport sequence numbers.
		_, err := tx.ExecContext(ctx, `INSERT INTO collector_events(collector_id,seq,ts,kind,message,gap_from,gap_to,dropped,source_table,first_ts,last_ts)
VALUES(?,(SELECT min(coalesce(min(seq),0),0)-1 FROM collector_events WHERE collector_id=?),?,'late_dropped',?,0,0,?,?,?,?)`,
			key.collector, key.collector, receivedAt, fmt.Sprintf("原始数据已清理，丢弃 %d 条 %s 迟到采样；时间范围 %d～%d（UTC 毫秒）", value.count, key.table, value.first, value.last), value.count, key.table, value.first, value.last)
		if err != nil {
			return nil, 0, batchCommitInfo{}, fmt.Errorf("保存迟到采样丢弃事件失败：%w", err)
		}
	}
	return accepted, minHealthTS, commitInfo, nil
}
