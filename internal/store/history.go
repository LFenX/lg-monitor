// Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor

package store

import (
	"context"
	"encoding/json"
	"fmt"
	"slices"
	"strconv"
	"strings"

	"github.com/LFenX/lg-monitor/internal/collector"
	"github.com/LFenX/lg-monitor/internal/config"
	"github.com/LFenX/lg-monitor/internal/pipeline"
	"github.com/LFenX/lg-monitor/internal/rules"
)

func (v *View) LoadReplay(ctx context.Context, rule config.Rule, since, until int64) (rules.ReplayData, error) {
	data := rules.ReplayData{Messages: []pipeline.Message{}, Hostnames: map[string]string{}, Warnings: []string{}}
	appendMessage := func(message pipeline.Message) error {
		if len(data.Messages) >= rules.MaxReplayRecords {
			return fmt.Errorf("历史采样超过 %d 条，请缩小回放范围", rules.MaxReplayRecords)
		}
		data.Messages = append(data.Messages, message)
		return nil
	}
	rows, err := v.db.QueryContext(ctx, `SELECT id,coalesce(hostname,'') FROM collectors`)
	if err != nil {
		return data, fmt.Errorf("读取回放主机选择信息失败：%w", err)
	}
	for rows.Next() {
		var id, name string
		if err := rows.Scan(&id, &name); err != nil {
			rows.Close()
			return data, err
		}
		data.Hostnames[id] = name
	}
	err = rows.Err()
	rows.Close()
	if err != nil {
		return data, err
	}
	if rule.Type == "eventlog" {
		return v.loadEventLogReplay(ctx, rule, since, until, data)
	}
	system := rule.Type == "metric_threshold" && !strings.HasPrefix(rule.Metric, "process.") && !strings.HasPrefix(rule.Metric, "script.")
	if system {
		rows, err := v.db.QueryContext(ctx, `WITH RECURSIVE cols(id) AS (
  SELECT MIN(collector_id) FROM system_metrics
  UNION ALL
  SELECT (SELECT MIN(collector_id) FROM system_metrics WHERE collector_id > cols.id)
  FROM cols WHERE id IS NOT NULL
)
SELECT collector_id, ts, detail FROM (
  SELECT s.collector_id, s.ts, s.detail
  FROM cols c
  JOIN system_metrics s
    ON s.collector_id = c.id
   AND s.ts = (SELECT MAX(p.ts) FROM system_metrics p WHERE p.collector_id = c.id AND p.ts < ? AND p.ts <= ?)
  WHERE c.id IS NOT NULL
  UNION ALL
  SELECT s.collector_id, s.ts, s.detail
  FROM cols c
  JOIN system_metrics s
    ON s.collector_id = c.id AND s.ts >= ? AND s.ts <= ?
  WHERE c.id IS NOT NULL
) ORDER BY ts, collector_id LIMIT ?`, since, until, since, until, rules.MaxReplayRecords+1)
		if err != nil {
			return data, fmt.Errorf("读取系统指标历史失败：%w", err)
		}
		defer rows.Close()
		for rows.Next() {
			var message pipeline.Message
			var detail string
			var metrics collector.SystemMetrics
			if err := rows.Scan(&message.CollectorID, &message.TS, &detail); err != nil {
				return data, err
			}
			if err := json.Unmarshal([]byte(detail), &metrics); err != nil {
				return data, fmt.Errorf("解码系统指标历史失败：%w", err)
			}
			message.Kind, message.SystemMetrics = pipeline.KindSystemMetrics, &metrics
			if err := appendMessage(message); err != nil {
				return data, err
			}
		}
		return data, rows.Err()
	}
	rows, err = v.db.QueryContext(ctx, `WITH RECURSIVE cols(id) AS (
  SELECT MIN(collector_id) FROM target_status
  UNION ALL
  SELECT (SELECT MIN(collector_id) FROM target_status WHERE collector_id > cols.id)
  FROM cols WHERE id IS NOT NULL
)
SELECT collector_id, ts, detail FROM (
  SELECT s.collector_id, s.ts, s.detail
  FROM cols c
  JOIN target_status s
    ON s.collector_id = c.id AND s.target_id = ?
   AND s.ts = (SELECT MAX(p.ts) FROM target_status p WHERE p.collector_id = c.id AND p.target_id = ? AND p.ts < ? AND p.ts <= ?)
  WHERE c.id IS NOT NULL
  UNION ALL
  SELECT s.collector_id, s.ts, s.detail
  FROM cols c
  JOIN target_status s
    ON s.collector_id = c.id AND s.target_id = ? AND s.ts >= ? AND s.ts <= ?
  WHERE c.id IS NOT NULL
) ORDER BY ts, collector_id LIMIT ?`, rule.Target, rule.Target, since, until, rule.Target, since, until, rules.MaxReplayRecords+1)
	if err != nil {
		return data, fmt.Errorf("读取目标状态历史失败：%w", err)
	}
	for rows.Next() {
		var message pipeline.Message
		var detail string
		var status pipeline.TargetStatus
		if err := rows.Scan(&message.CollectorID, &message.TS, &detail); err != nil {
			rows.Close()
			return data, err
		}
		if err := json.Unmarshal([]byte(detail), &status); err != nil {
			rows.Close()
			return data, fmt.Errorf("解码目标历史失败：%w", err)
		}
		message.Kind, message.TargetStatus = pipeline.KindTargetStatus, &status
		if err := appendMessage(message); err != nil {
			rows.Close()
			return data, err
		}
	}
	err = rows.Err()
	rows.Close()
	if err != nil {
		return data, err
	}
	statusEnd := len(data.Messages)
	if rule.Type == "probe_failed" || rule.Type == "script_failed" || rule.Type == "cert_expiry" || strings.HasPrefix(rule.Metric, "script.") {
		rows, err = v.db.QueryContext(ctx, `WITH RECURSIVE
cols(id) AS (
  SELECT MIN(collector_id) FROM probe_results
  UNION ALL
  SELECT (SELECT MIN(collector_id) FROM probe_results WHERE collector_id > cols.id)
  FROM cols WHERE id IS NOT NULL
),
probes(collector_id, probe) AS (
  SELECT c.id, (SELECT MIN(probe) FROM probe_results WHERE collector_id = c.id AND target_id = ?)
  FROM cols c WHERE c.id IS NOT NULL
  UNION ALL
  SELECT pr.collector_id, (SELECT MIN(probe) FROM probe_results WHERE collector_id = pr.collector_id AND target_id = ? AND probe > pr.probe)
  FROM probes pr WHERE pr.probe IS NOT NULL
)
SELECT collector_id, ts, probe, ok, latency_ms, err_msg, ptype, msg, not_after, subj FROM (
  SELECT s.rowid AS rid, s.collector_id, s.ts, s.probe, s.ok, s.latency_ms, coalesce(s.error,'') AS err_msg, s.type AS ptype, s.message AS msg, coalesce(s.tls_not_after,0) AS not_after, s.tls_subject AS subj
  FROM probes pr
  JOIN probe_results s
    ON s.collector_id = pr.collector_id AND s.target_id = ? AND s.probe = pr.probe
   AND s.ts = (SELECT MAX(p.ts) FROM probe_results p WHERE p.collector_id = pr.collector_id AND p.target_id = ? AND p.probe = pr.probe AND p.ts < ? AND p.ts <= ?)
  WHERE pr.probe IS NOT NULL
  UNION ALL
  SELECT s.rowid AS rid, s.collector_id, s.ts, s.probe, s.ok, s.latency_ms, coalesce(s.error,'') AS err_msg, s.type AS ptype, s.message AS msg, coalesce(s.tls_not_after,0) AS not_after, s.tls_subject AS subj
  FROM cols c
  JOIN probe_results s
    ON s.collector_id = c.id AND s.target_id = ? AND s.ts >= ? AND s.ts <= ?
  WHERE c.id IS NOT NULL
) ORDER BY ts, rid LIMIT ?`, rule.Target, rule.Target, rule.Target, rule.Target, since, until, rule.Target, since, until, rules.MaxReplayRecords+1)
		if err != nil {
			return data, fmt.Errorf("读取探测历史失败：%w", err)
		}
		start := len(data.Messages)
		for rows.Next() {
			var message pipeline.Message
			var probe collector.ProbeResult
			var index string
			probe.TargetID = rule.Target
			if err := rows.Scan(&message.CollectorID, &message.TS, &index, &probe.OK, &probe.LatencyMS, &probe.Error, &probe.Type, &probe.Message, &probe.TLSNotAfter, &probe.TLSSubject); err != nil {
				rows.Close()
				return data, err
			}
			probe.Probe, err = strconv.Atoi(index)
			if err != nil {
				rows.Close()
				return data, fmt.Errorf("探测历史编号无效：%w", err)
			}
			probe.TS = message.TS
			message.Kind, message.ProbeResult = pipeline.KindProbeResult, &probe
			if err := appendMessage(message); err != nil {
				rows.Close()
				return data, err
			}
		}
		err = rows.Err()
		rows.Close()
		if err != nil {
			return data, err
		}
		type scriptKey struct {
			collector, probe string
			ts               int64
		}
		type scriptFetchPlan struct {
			priorSet  map[int64]struct{}
			hasWindow bool
			minWindow int64
			maxWindow int64
		}
		scriptIndex := map[scriptKey][]int{}
		collectorPlans := map[string]*scriptFetchPlan{}
		for i := start; i < len(data.Messages); i++ {
			message := &data.Messages[i]
			if message.ProbeResult.Type != "script" {
				continue
			}
			message.ProbeResult.Metrics = map[string]float64{}
			k := scriptKey{collector: message.CollectorID, probe: strconv.Itoa(message.ProbeResult.Probe), ts: message.TS}
			scriptIndex[k] = append(scriptIndex[k], i)
			plan := collectorPlans[message.CollectorID]
			if plan == nil {
				plan = &scriptFetchPlan{}
				collectorPlans[message.CollectorID] = plan
			}
			// Separate prior-baseline timestamps (ts < since) from the in-window [min, max] range
			// so a long gap before `since` never triggers a wide range scan across script_metrics.
			if message.TS < since {
				if plan.priorSet == nil {
					plan.priorSet = map[int64]struct{}{}
				}
				plan.priorSet[message.TS] = struct{}{}
			} else if !plan.hasWindow {
				plan.hasWindow = true
				plan.minWindow, plan.maxWindow = message.TS, message.TS
			} else {
				plan.minWindow = min(plan.minWindow, message.TS)
				plan.maxWindow = max(plan.maxWindow, message.TS)
			}
		}
		if len(scriptIndex) > 0 {
			scanScriptMetrics := func(cid, query string, args []any) error {
				metrics, err := v.db.QueryContext(ctx, query, args...)
				if err != nil {
					return fmt.Errorf("读取脚本指标历史失败：%w", err)
				}
				for metrics.Next() {
					var probeStr, name string
					var ts int64
					var value float64
					if err := metrics.Scan(&probeStr, &ts, &name, &value); err != nil {
						metrics.Close()
						return err
					}
					if indices, ok := scriptIndex[scriptKey{collector: cid, probe: probeStr, ts: ts}]; ok {
						for _, idx := range indices {
							data.Messages[idx].ProbeResult.Metrics[name] = value
						}
					}
				}
				err = metrics.Err()
				metrics.Close()
				return err
			}
			cids := make([]string, 0, len(collectorPlans))
			for cid := range collectorPlans {
				cids = append(cids, cid)
			}
			slices.Sort(cids)
			const priorChunkSize = 250
			for _, cid := range cids {
				plan := collectorPlans[cid]
				var priorTS []int64
				if len(plan.priorSet) > 0 {
					priorTS = make([]int64, 0, len(plan.priorSet))
					for ts := range plan.priorSet {
						priorTS = append(priorTS, ts)
					}
					slices.Sort(priorTS)
				}
				if len(priorTS) > 0 && len(priorTS) <= priorChunkSize && plan.hasWindow {
					placeholders := strings.Repeat("?,", len(priorTS)-1) + "?"
					query := `SELECT probe,ts,name,value FROM script_metrics WHERE collector_id=? AND target_id=? AND ts IN (` + placeholders + `)
UNION ALL
SELECT probe,ts,name,value FROM script_metrics WHERE collector_id=? AND target_id=? AND ts>=? AND ts<=?`
					args := make([]any, 0, 2+len(priorTS)+4)
					args = append(args, cid, rule.Target)
					for _, ts := range priorTS {
						args = append(args, ts)
					}
					args = append(args, cid, rule.Target, plan.minWindow, plan.maxWindow)
					if err := scanScriptMetrics(cid, query, args); err != nil {
						return data, err
					}
					continue
				}
				for offset := 0; offset < len(priorTS); offset += priorChunkSize {
					end := min(offset+priorChunkSize, len(priorTS))
					chunk := priorTS[offset:end]
					placeholders := strings.Repeat("?,", len(chunk)-1) + "?"
					query := `SELECT probe,ts,name,value FROM script_metrics WHERE collector_id=? AND target_id=? AND ts IN (` + placeholders + `)`
					args := make([]any, 0, 2+len(chunk))
					args = append(args, cid, rule.Target)
					for _, ts := range chunk {
						args = append(args, ts)
					}
					if err := scanScriptMetrics(cid, query, args); err != nil {
						return data, err
					}
				}
				if plan.hasWindow {
					if err := scanScriptMetrics(cid, `SELECT probe,ts,name,value FROM script_metrics WHERE collector_id=? AND target_id=? AND ts>=? AND ts<=?`, []any{cid, rule.Target, plan.minWindow, plan.maxWindow}); err != nil {
						return data, err
					}
				}
			}
		}
	}
	if strings.HasPrefix(rule.Metric, "process.") {
		rows, err = v.db.QueryContext(ctx, `WITH RECURSIVE cols(id) AS (
  SELECT MIN(collector_id) FROM process_samples
  UNION ALL
  SELECT (SELECT MIN(collector_id) FROM process_samples WHERE collector_id > cols.id)
  FROM cols WHERE id IS NOT NULL
),
prior_max(collector_id, pid, ts) AS (
  SELECT p.collector_id, p.pid, MAX(p.ts)
  FROM cols c
  JOIN process_samples p
    ON p.collector_id = c.id AND p.target_id = ? AND p.ts < ? AND p.ts <= ?
  WHERE c.id IS NOT NULL
  GROUP BY p.collector_id, p.pid
)
SELECT collector_id, ts, pid, cpu, rss, created_at FROM (
  SELECT s.rowid AS rid, s.collector_id, s.ts, s.pid, s.cpu, s.rss, s.created_at
  FROM prior_max pm
  JOIN process_samples s
    ON s.collector_id = pm.collector_id AND s.target_id = ? AND s.ts = pm.ts AND s.pid = pm.pid
  UNION ALL
  SELECT s.rowid AS rid, s.collector_id, s.ts, s.pid, s.cpu, s.rss, s.created_at
  FROM cols c
  JOIN process_samples s
    ON s.collector_id = c.id AND s.target_id = ? AND s.ts >= ? AND s.ts <= ?
  WHERE c.id IS NOT NULL
) ORDER BY ts, rid LIMIT ?`, rule.Target, since, until, rule.Target, rule.Target, since, until, rules.MaxReplayRecords+1)
		if err != nil {
			return data, fmt.Errorf("读取进程指标历史失败：%w", err)
		}
		start := len(data.Messages)
		for rows.Next() {
			var message pipeline.Message
			var sample pipeline.ProcessSample
			sample.TargetID = rule.Target
			if err := rows.Scan(&message.CollectorID, &message.TS, &sample.PID, &sample.CPUPercent, &sample.RSS, &sample.CreatedAt); err != nil {
				rows.Close()
				return data, err
			}
			message.Kind, message.ProcessSample = pipeline.KindProcessSample, &sample
			if err := appendMessage(message); err != nil {
				rows.Close()
				return data, err
			}
		}
		err = rows.Err()
		rows.Close()
		if err != nil {
			return data, err
		}
		// Merge-join legacy created_at==0 rows against already-loaded target_status messages in memory,
		// falling back to a point lookup only for rare samples older than the earliest loaded status.
		var statusesByCollector map[string][]int
		var cursors map[string]int
		skipped := 0
		for i := start; i < len(data.Messages); i++ {
			message := &data.Messages[i]
			sample := message.ProcessSample
			if sample.CreatedAt != 0 {
				continue
			}
			if statusesByCollector == nil {
				statusesByCollector = make(map[string][]int)
				cursors = make(map[string]int)
				for j := 0; j < statusEnd; j++ {
					if data.Messages[j].Kind == pipeline.KindTargetStatus && data.Messages[j].TargetStatus != nil {
						cid := data.Messages[j].CollectorID
						statusesByCollector[cid] = append(statusesByCollector[cid], j)
					}
				}
			}
			list := statusesByCollector[message.CollectorID]
			idx := cursors[message.CollectorID]
			for idx+1 < len(list) && data.Messages[list[idx+1]].TS <= message.TS {
				idx++
			}
			cursors[message.CollectorID] = idx
			if len(list) > 0 && data.Messages[list[idx]].TS <= message.TS {
				status := data.Messages[list[idx]].TargetStatus
				for _, process := range status.Processes {
					if process.PID == sample.PID && process.CreatedAt <= message.TS {
						sample.CreatedAt = process.CreatedAt
						break
					}
				}
			} else {
				var detail string
				err := v.db.QueryRowContext(ctx, `SELECT detail FROM target_status WHERE collector_id=? AND target_id=? AND ts<=? ORDER BY ts DESC LIMIT 1`, message.CollectorID, rule.Target, message.TS).Scan(&detail)
				if err == nil {
					var status pipeline.TargetStatus
					if json.Unmarshal([]byte(detail), &status) == nil {
						for _, process := range status.Processes {
							if process.PID == sample.PID && process.CreatedAt <= message.TS {
								sample.CreatedAt = process.CreatedAt
								break
							}
						}
					}
				}
			}
			if ctx.Err() != nil {
				return data, ctx.Err()
			}
			if sample.CreatedAt == 0 {
				skipped++
			}
		}
		if skipped > 0 {
			filtered := data.Messages[:0]
			for _, message := range data.Messages {
				if message.ProcessSample == nil || message.ProcessSample.CreatedAt > 0 {
					filtered = append(filtered, message)
				}
			}
			data.Messages = filtered
			data.Warnings = append(data.Warnings, fmt.Sprintf("已跳过 %d 条无法确认创建时间的旧进程采样，未伪造 PID 身份", skipped))
		}
	}
	return data, nil
}
