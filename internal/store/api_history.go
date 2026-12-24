// Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor

package store

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strings"
)

const MaxHistoryPoints = 10000

var ErrHistoryTooLarge = errors.New("历史结果超过 10000 条，请缩小时间范围、指定采集器或选择更大的 step")

type HistoryRange struct {
	From int64  `json:"from"`
	To   int64  `json:"to"`
	Step string `json:"step" jsonschema:"enum=raw,enum=1m,enum=1h"`
}

func (r HistoryRange) Validate() error {
	if r.From < 0 || r.To < r.From {
		return fmt.Errorf("历史时间须为非负 UTC Unix 毫秒，且 from 不能晚于 to")
	}
	if r.Step != "raw" && r.Step != "1m" && r.Step != "1h" {
		return fmt.Errorf("step 必须为 raw、1m 或 1h")
	}
	return nil
}

type MetricPoint struct {
	CollectorID string  `json:"collectorId"`
	TargetID    string  `json:"targetId,omitempty"`
	Name        string  `json:"name"`
	Resource    string  `json:"resource,omitempty"`
	Probe       string  `json:"probe,omitempty"`
	TS          int64   `json:"ts"`
	Samples     int64   `json:"samples"`
	Sum         float64 `json:"sum"`
	Max         float64 `json:"max"`
	Average     float64 `json:"average"`
}

type ProbePoint struct {
	Probe            int     `json:"probe"`
	TS               int64   `json:"ts"`
	Samples          int64   `json:"samples"`
	Successes        int64   `json:"successes"`
	LatencySum       float64 `json:"latencySum"`
	SuccessRate      float64 `json:"successRate"`
	AverageLatencyMS float64 `json:"averageLatencyMs"`
	Type             string  `json:"type,omitempty"`
	Error            string  `json:"error,omitempty"`
	Message          string  `json:"message,omitempty"`
	TLSNotAfter      *int64  `json:"tlsNotAfter" jsonschema:"nullable"`
	TLSSubject       string  `json:"tlsSubject"`
}

type ProbeCertificate struct {
	Probe       int    `json:"probe"`
	TS          int64  `json:"ts"`
	TLSNotAfter int64  `json:"tlsNotAfter"`
	TLSSubject  string `json:"tlsSubject"`
}

type TargetHistoryResult struct {
	HistoryRange
	CollectorID  string             `json:"collectorId"`
	TargetID     string             `json:"targetId"`
	States       []TargetRecord     `json:"states"`
	Probes       []ProbePoint       `json:"probes"`
	Processes    []MetricPoint      `json:"processes"`
	Notes        []string           `json:"notes"`
	Certificates []ProbeCertificate `json:"certificates"`
}

type MetricHistoryResult struct {
	HistoryRange
	Metrics []MetricPoint `json:"metrics"`
}

func (v *View) MetricHistory(ctx context.Context, collectorID, name string, period HistoryRange) (MetricHistoryResult, error) {
	result := MetricHistoryResult{HistoryRange: period, Metrics: []MetricPoint{}}
	if err := period.Validate(); err != nil {
		return result, err
	}
	points, err := v.metricHistory(ctx, collectorID, "", name, period)
	result.Metrics = points
	return result, err
}

func (v *View) TargetHistory(ctx context.Context, collectorID, targetID string, period HistoryRange) (TargetHistoryResult, error) {
	result := TargetHistoryResult{HistoryRange: period, CollectorID: collectorID, TargetID: targetID, States: []TargetRecord{}, Probes: []ProbePoint{}, Processes: []MetricPoint{}, Notes: []string{}, Certificates: []ProbeCertificate{}}
	if err := period.Validate(); err != nil {
		return result, err
	}
	if collectorID == "" || targetID == "" {
		return result, fmt.Errorf("目标历史必须指定采集器与目标 ID")
	}
	rows, err := v.db.QueryContext(ctx, `SELECT collector_id,target_id,ts,state,detail FROM target_status WHERE collector_id=? AND target_id=? AND ts>=? AND ts<=? ORDER BY ts LIMIT ?`, collectorID, targetID, period.From, period.To, MaxHistoryPoints+1)
	if err != nil {
		return result, fmt.Errorf("读取目标状态历史失败：%w", err)
	}
	for rows.Next() {
		var row TargetRecord
		var detail string
		if err := rows.Scan(&row.CollectorID, &row.TargetID, &row.TS, &row.State, &detail); err != nil {
			rows.Close()
			return result, fmt.Errorf("读取状态历史字段失败：%w", err)
		}
		row.Detail = []byte(detail)
		result.States = append(result.States, row)
	}
	err = rows.Err()
	rows.Close()
	if err != nil {
		return result, fmt.Errorf("遍历状态历史失败：%w", err)
	}
	if len(result.States) > MaxHistoryPoints {
		return result, ErrHistoryTooLarge
	}
	result.Processes, err = v.metricHistory(ctx, collectorID, targetID, "", period)
	if err != nil {
		return result, err
	}
	result.Probes, err = v.probeHistory(ctx, collectorID, targetID, period)
	if err != nil {
		return result, err
	}
	result.Certificates, err = v.probeCertificates(ctx, collectorID, targetID)
	if period.Step != "raw" {
		result.Notes = append(result.Notes, "探测与进程指标使用完整时间桶；状态仍为原始采样，超出原始保留期的状态不可恢复")
	}
	return result, err
}

func rawMetricSingleQuery(collectorID, targetID, name string, period HistoryRange) (string, []any, bool) {
	// Narrow raw metric queries to a single backing table when possible instead of scanning all 5 tables with json_each.
	if targetID != "" && (name == "" || name == "process.cpu_percent" || name == "process.rss_bytes") {
		where := `ts>=? AND ts<=? AND target_id=?`
		args := []any{period.From, period.To, targetID}
		if collectorID != "" {
			where += ` AND collector_id=?`
			args = append(args, collectorID)
		}
		if name == "process.cpu_percent" {
			return `SELECT collector_id,target_id,'process.cpu_percent' AS name,'' AS resource,'' AS probe,ts,1 AS samples,total(cpu) AS sum_value,total(cpu) AS max_value FROM process_samples WHERE ` + where + ` GROUP BY collector_id,target_id,ts`, args, true
		}
		if name == "process.rss_bytes" {
			return `SELECT collector_id,target_id,'process.rss_bytes' AS name,'' AS resource,'' AS probe,ts,1 AS samples,total(rss) AS sum_value,total(rss) AS max_value FROM process_samples WHERE ` + where + ` GROUP BY collector_id,target_id,ts`, args, true
		}
		return `SELECT p.collector_id,p.target_id,j.key AS name,'' AS resource,'' AS probe,p.ts,1 AS samples,j.value AS sum_value,j.value AS max_value FROM (SELECT collector_id,target_id,ts,total(cpu) AS cpu,total(rss) AS rss FROM process_samples WHERE ` + where + ` GROUP BY collector_id,target_id,ts) p, json_each(json_object('process.cpu_percent',cpu,'process.rss_bytes',rss)) j`, args, true
	}
	if targetID != "" {
		// Target-scoped raw queries only allow process.cpu_percent / process.rss_bytes.
		return "", nil, false
	}
	if name == "" {
		return "", nil, false
	}
	addCollector := func(where string, args []any) (string, []any) {
		if collectorID != "" {
			where += ` AND collector_id=?`
			args = append(args, collectorID)
		}
		return where, args
	}
	switch name {
	case "system.cpu_percent", "system.memory_total_bytes", "system.memory_used_bytes",
		"system.memory_available_bytes", "system.memory_percent", "system.uptime_seconds",
		"system.swap_percent", "system.load1":
		colMap := map[string]string{
			"system.cpu_percent":            "cpu",
			"system.memory_total_bytes":     "memory_total",
			"system.memory_used_bytes":      "memory_used",
			"system.memory_available_bytes": "memory_available",
			"system.memory_percent":         "memory_percent",
			"system.uptime_seconds":         "uptime",
			"system.swap_percent":           "CASE WHEN json_extract(detail,'$.swapTotal')>0 THEN json_extract(detail,'$.swapPercent') END",
			"system.load1":                  "json_extract(detail,'$.load1')",
		}
		expr := colMap[name]
		where, args := addCollector(`ts>=? AND ts<=?`, []any{period.From, period.To})
		return `SELECT collector_id,'' AS target_id,? AS name,'' AS resource,'' AS probe,ts,1 AS samples,v AS sum_value,v AS max_value FROM (SELECT collector_id,ts,` + expr + ` AS v FROM system_metrics WHERE ` + where + `) WHERE v IS NOT NULL`, append([]any{name}, args...), true
	case "disk.total_bytes", "disk.used_bytes", "disk.free_bytes", "disk.used_percent":
		colMap := map[string]string{
			"disk.total_bytes":  "total",
			"disk.used_bytes":   "used",
			"disk.free_bytes":   "free",
			"disk.used_percent": "used_percent",
		}
		expr := colMap[name]
		where, args := addCollector(`ts>=? AND ts<=?`, []any{period.From, period.To})
		return `SELECT collector_id,'' AS target_id,? AS name,path AS resource,'' AS probe,ts,1 AS samples,` + expr + ` AS sum_value,` + expr + ` AS max_value FROM disk_metrics WHERE ` + where, append([]any{name}, args...), true
	case "network.bytes_sent", "network.bytes_received", "network.send_bytes_per_sec", "network.receive_bytes_per_sec":
		colMap := map[string]string{
			"network.bytes_sent":            "bytes_sent",
			"network.bytes_received":        "bytes_received",
			"network.send_bytes_per_sec":    "send_bytes_per_sec",
			"network.receive_bytes_per_sec": "receive_bytes_per_sec",
		}
		expr := colMap[name]
		where, args := addCollector(`ts>=? AND ts<=?`, []any{period.From, period.To})
		return `SELECT collector_id,'' AS target_id,? AS name,name AS resource,'' AS probe,ts,1 AS samples,` + expr + ` AS sum_value,` + expr + ` AS max_value FROM network_metrics WHERE ` + where, append([]any{name}, args...), true
	case "process.cpu_percent", "process.rss_bytes":
		expr := "total(cpu)"
		if name == "process.rss_bytes" {
			expr = "total(rss)"
		}
		where, args := addCollector(`ts>=? AND ts<=?`, []any{period.From, period.To})
		return `SELECT collector_id,target_id,? AS name,'' AS resource,'' AS probe,ts,1 AS samples,` + expr + ` AS sum_value,` + expr + ` AS max_value FROM process_samples WHERE ` + where + ` GROUP BY collector_id,target_id,ts`, append([]any{name}, args...), true
	}
	if strings.HasPrefix(name, "script.") {
		scriptName := strings.TrimPrefix(name, "script.")
		where, args := addCollector(`ts>=? AND ts<=? AND name=?`, []any{period.From, period.To, scriptName})
		return `SELECT collector_id,target_id,'script.'||name AS name,'' AS resource,probe,ts,1 AS samples,value AS sum_value,value AS max_value FROM script_metrics WHERE ` + where, args, true
	}
	return "", nil, false
}

func (v *View) metricHistory(ctx context.Context, collectorID, targetID, name string, period HistoryRange) ([]MetricPoint, error) {
	var query string
	args := []any{}
	if period.Step == "raw" {
		if fastQuery, fastArgs, ok := rawMetricSingleQuery(collectorID, targetID, name, period); ok {
			query = fastQuery
			args = fastArgs
		} else {
			rawUnion, unionArgs := buildRawMetricPointsQuery(collectorID, period.From, period.To)
			query = `WITH metric_points(collector_id,target_id,name,resource,probe,ts,samples,sum_value,max_value) AS (` + rawUnion + `)
SELECT collector_id,target_id,name,resource,probe,ts,samples,sum_value,max_value FROM metric_points WHERE 1=1`
			args = append(args, unionArgs...)
			if targetID != "" {
				query += ` AND target_id=? AND name IN ('process.cpu_percent','process.rss_bytes')`
				args = append(args, targetID)
			}
			if name != "" {
				query += ` AND name=?`
				args = append(args, name)
			}
		}
	} else {
		table, width := "metric_minute", minuteMS
		if period.Step == "1h" {
			table, width = "metric_hour", hourMS
		}
		to := min(period.To, v.now().UnixMilli()-width)
		if to < period.From {
			return []MetricPoint{}, nil
		}
		query = `SELECT collector_id,target_id,name,resource,probe,ts,samples,sum_value,max_value FROM ` + table + ` WHERE ts>=? AND ts<=?`
		args = append(args, period.From, to)
		if collectorID != "" {
			query += ` AND collector_id=?`
			args = append(args, collectorID)
		}
		if targetID != "" {
			query += ` AND target_id=? AND name IN ('process.cpu_percent','process.rss_bytes') AND resource='' AND probe=''`
			args = append(args, targetID)
		}
		if name != "" {
			query += ` AND name=?`
			args = append(args, name)
		}
	}
	query += ` ORDER BY ts,collector_id,target_id,name,resource,probe LIMIT ?`
	args = append(args, MaxHistoryPoints+1)
	rows, err := v.db.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, fmt.Errorf("查询指标历史失败：%w", err)
	}
	defer rows.Close()
	result := []MetricPoint{}
	for rows.Next() {
		var row MetricPoint
		if err := rows.Scan(&row.CollectorID, &row.TargetID, &row.Name, &row.Resource, &row.Probe, &row.TS, &row.Samples, &row.Sum, &row.Max); err != nil {
			return nil, fmt.Errorf("读取指标历史字段失败：%w", err)
		}
		if row.Samples > 0 {
			row.Average = row.Sum / float64(row.Samples)
		}
		result = append(result, row)
		if len(result) > MaxHistoryPoints {
			return nil, ErrHistoryTooLarge
		}
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("遍历指标历史失败：%w", err)
	}
	return result, nil
}

// DeviceSystemSeries groups CPU, memory, and swap points fetched in a single pass per resolution.
type DeviceSystemSeries struct {
	RawCPU, RawMem, RawSwap    []MetricPoint
	MinCPU, MinMem, MinSwap    []MetricPoint
	HourCPU, HourMem, HourSwap []MetricPoint
}

// ReadDeviceSystemHistory fetches raw (1h), minute (24h, covering both 6h and 24h), and hour (7d)
// CPU/memory/swap histories for one collector in 3 indexed scans instead of 12 separate MetricHistory queries.
func (v *View) ReadDeviceSystemHistory(ctx context.Context, collectorID string, rawFrom, minFrom, hourFrom, to int64) (DeviceSystemSeries, error) {
	var out DeviceSystemSeries
	ctx, cancel := context.WithTimeout(ctx, QueryBudget)
	defer cancel()
	nowMS := v.now().UnixMilli()

	// 1) Raw 1h system_metrics in a single covering scan.
	rawRows, err := v.db.QueryContext(ctx,
		`SELECT ts, cpu, memory_percent, CASE WHEN json_extract(detail,'$.swapTotal')>0 THEN json_extract(detail,'$.swapPercent') END FROM system_metrics WHERE collector_id=? AND ts>=? AND ts<=? ORDER BY ts`,
		collectorID, rawFrom, to)
	if err != nil {
		return out, fmt.Errorf("查询设备原始系统指标失败：%w", err)
	}
	for rawRows.Next() {
		var ts int64
		var cpuVal, memVal float64
		var swapVal sql.NullFloat64
		if err := rawRows.Scan(&ts, &cpuVal, &memVal, &swapVal); err != nil {
			rawRows.Close()
			return out, fmt.Errorf("读取设备原始系统指标失败：%w", err)
		}
		out.RawCPU = append(out.RawCPU, MetricPoint{TS: ts, Samples: 1, Sum: cpuVal, Max: cpuVal, Average: cpuVal})
		out.RawMem = append(out.RawMem, MetricPoint{TS: ts, Samples: 1, Sum: memVal, Max: memVal, Average: memVal})
		if swapVal.Valid {
			out.RawSwap = append(out.RawSwap, MetricPoint{TS: ts, Samples: 1, Sum: swapVal.Float64, Max: swapVal.Float64, Average: swapVal.Float64})
		}
	}
	if err := rawRows.Err(); err != nil {
		rawRows.Close()
		return out, fmt.Errorf("遍历设备原始系统指标失败：%w", err)
	}
	rawRows.Close()

	// 2) Minute (24h, reused for both 6h and 24h) and 3) Hour (7d) rollups.
	loadRollup := func(table string, width, from int64, cpuDst, memDst, swapDst *[]MetricPoint) error {
		rows, err := v.db.QueryContext(ctx,
			`SELECT name, ts, samples, sum_value, max_value FROM `+table+` WHERE source_table='system_metrics' AND collector_id=? AND target_id='' AND name IN ('system.cpu_percent','system.memory_percent','system.swap_percent') AND resource='' AND probe='' AND ts>=? AND ts<=? AND ts<=?-? ORDER BY ts`,
			collectorID, from, to, nowMS, width)
		if err != nil {
			return fmt.Errorf("查询设备汇总指标失败：%w", err)
		}
		defer rows.Close()
		for rows.Next() {
			var name string
			var p MetricPoint
			if err := rows.Scan(&name, &p.TS, &p.Samples, &p.Sum, &p.Max); err != nil {
				return fmt.Errorf("读取设备汇总指标失败：%w", err)
			}
			if p.Samples > 0 {
				p.Average = p.Sum / float64(p.Samples)
			}
			switch name {
			case "system.cpu_percent":
				*cpuDst = append(*cpuDst, p)
			case "system.memory_percent":
				*memDst = append(*memDst, p)
			case "system.swap_percent":
				*swapDst = append(*swapDst, p)
			}
		}
		return rows.Err()
	}
	if err := loadRollup("metric_minute", minuteMS, minFrom, &out.MinCPU, &out.MinMem, &out.MinSwap); err != nil {
		return out, err
	}
	if err := loadRollup("metric_hour", hourMS, hourFrom, &out.HourCPU, &out.HourMem, &out.HourSwap); err != nil {
		return out, err
	}
	return out, nil
}

// buildRawMetricPointsQuery pushes collector_id and ts bounds directly into all 5 UNION ALL branches
// so SQLite seeks per-collector composite indexes instead of scanning every collector across all tables.
func buildRawMetricPointsQuery(collectorID string, from, to int64) (string, []any) {
	var args []any
	where := func(alias string) string {
		prefix := ""
		if alias != "" {
			prefix = alias + "."
		}
		if collectorID != "" {
			args = append(args, collectorID, from, to)
			return prefix + `collector_id=? AND ` + prefix + `ts>=? AND ` + prefix + `ts<=?`
		}
		args = append(args, from, to)
		return prefix + `ts>=? AND ` + prefix + `ts<=?`
	}
	wSys := where("s")
	wDisk := where("d")
	wNet := where("n")
	wScript := where("")
	wProc := where("")
	q := `SELECT s.collector_id,'',j.key,'','',s.ts,1,j.value,j.value FROM system_metrics s,
json_each(json_object('system.cpu_percent',cpu,'system.memory_total_bytes',memory_total,'system.memory_used_bytes',memory_used,
'system.memory_available_bytes',memory_available,'system.memory_percent',memory_percent,'system.uptime_seconds',uptime,
'system.swap_percent',CASE WHEN json_extract(detail,'$.swapTotal')>0 THEN json_extract(detail,'$.swapPercent') END,
'system.load1',json_extract(detail,'$.load1'))) j
WHERE j.value IS NOT NULL AND ` + wSys + `
UNION ALL SELECT d.collector_id,'',j.key,d.path,'',d.ts,1,j.value,j.value FROM disk_metrics d,
json_each(json_object('disk.total_bytes',total,'disk.used_bytes',used,'disk.free_bytes',free,'disk.used_percent',used_percent)) j
WHERE ` + wDisk + `
UNION ALL SELECT n.collector_id,'',j.key,n.name,'',n.ts,1,j.value,j.value FROM network_metrics n,
json_each(json_object('network.bytes_sent',bytes_sent,'network.bytes_received',bytes_received,'network.send_bytes_per_sec',send_bytes_per_sec,'network.receive_bytes_per_sec',receive_bytes_per_sec)) j
WHERE ` + wNet + `
UNION ALL SELECT collector_id,target_id,'script.'||name,'',probe,ts,1,value,value FROM script_metrics
WHERE ` + wScript + `
UNION ALL SELECT p.collector_id,p.target_id,j.key,'','',p.ts,1,j.value,j.value FROM
(SELECT collector_id,target_id,ts,total(cpu) AS cpu,total(rss) AS rss FROM process_samples
WHERE ` + wProc + ` GROUP BY collector_id,target_id,ts) p,
json_each(json_object('process.cpu_percent',cpu,'process.rss_bytes',rss)) j`
	return q, args
}

func (v *View) probeHistory(ctx context.Context, collectorID, targetID string, period HistoryRange) ([]ProbePoint, error) {
	query := `SELECT probe,ts,1,CASE WHEN ok THEN 1 ELSE 0 END,latency_ms,type,error,message,tls_not_after,tls_subject FROM probe_results WHERE collector_id=? AND target_id=? AND ts>=? AND ts<=?`
	args := []any{collectorID, targetID, period.From, period.To}
	if period.Step != "raw" {
		table, width := "probe_minute", minuteMS
		if period.Step == "1h" {
			table, width = "probe_hour", hourMS
		}
		to := min(period.To, v.now().UnixMilli()-width)
		if to < period.From {
			return []ProbePoint{}, nil
		}
		// Uses probe_minute_target_ts / probe_hour_target_ts (collector_id, target_id, ts, probe) directly with no temp sort.
		query = `SELECT probe,ts,samples,successes,latency_sum,'','','',NULL,'' FROM ` + table + ` WHERE collector_id=? AND target_id=? AND ts>=? AND ts<=?`
		args = []any{collectorID, targetID, period.From, to}
	}
	query += ` ORDER BY ts,probe LIMIT ?`
	args = append(args, MaxHistoryPoints+1)
	rows, err := v.db.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, fmt.Errorf("读取探测历史失败：%w", err)
	}
	defer rows.Close()
	result := []ProbePoint{}
	for rows.Next() {
		var row ProbePoint
		if err := rows.Scan(&row.Probe, &row.TS, &row.Samples, &row.Successes, &row.LatencySum, &row.Type, &row.Error, &row.Message, &row.TLSNotAfter, &row.TLSSubject); err != nil {
			return nil, fmt.Errorf("读取探测历史字段失败：%w", err)
		}
		if row.Samples > 0 {
			row.SuccessRate = float64(row.Successes) / float64(row.Samples)
			row.AverageLatencyMS = row.LatencySum / float64(row.Samples)
		}
		result = append(result, row)
		if len(result) > MaxHistoryPoints {
			return nil, ErrHistoryTooLarge
		}
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("遍历探测历史失败：%w", err)
	}
	return result, nil
}

func (v *View) probeCertificates(ctx context.Context, collectorID, targetID string) ([]ProbeCertificate, error) {
	// Loose index scan restricted to one (collector_id, target_id) prefix on the partial index
	// probe_results_certificates avoids enumerating unrelated collectors or targets.
	rows, err := v.db.QueryContext(ctx, `WITH RECURSIVE
cert_probes(probe) AS (
  SELECT MIN(probe) FROM probe_results WHERE tls_not_after IS NOT NULL AND collector_id=? AND target_id=?
  UNION ALL
  SELECT (SELECT MIN(probe) FROM probe_results WHERE tls_not_after IS NOT NULL AND collector_id=? AND target_id=? AND probe > cert_probes.probe)
  FROM cert_probes WHERE probe IS NOT NULL
),
cert_latest(rid) AS (
  SELECT (
    SELECT p.rowid FROM probe_results p
    WHERE p.tls_not_after IS NOT NULL AND p.collector_id=? AND p.target_id=? AND p.probe=cert_probes.probe
    ORDER BY p.ts DESC, p.rowid DESC
    LIMIT 1
  )
  FROM cert_probes WHERE probe IS NOT NULL
)
SELECT p.probe, p.ts, p.tls_not_after, p.tls_subject
FROM cert_latest l
JOIN probe_results p ON p.rowid = l.rid
WHERE l.rid IS NOT NULL
ORDER BY CAST(p.probe AS INTEGER)`, collectorID, targetID, collectorID, targetID, collectorID, targetID)
	if err != nil {
		return nil, fmt.Errorf("读取最新证书信息失败：%w", err)
	}
	defer rows.Close()
	result := []ProbeCertificate{}
	for rows.Next() {
		var row ProbeCertificate
		if err := rows.Scan(&row.Probe, &row.TS, &row.TLSNotAfter, &row.TLSSubject); err != nil {
			return nil, fmt.Errorf("读取最新证书字段失败：%w", err)
		}
		result = append(result, row)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("遍历最新证书信息失败：%w", err)
	}
	return result, nil
}

func (s *Store) RemoveSilence(ctx context.Context, id string) error {
	if strings.TrimSpace(id) == "" {
		return fmt.Errorf("删除静音需要静音 ID")
	}
	return s.operation(ctx, func(ctx context.Context, tx *sql.Tx) error {
		result, err := tx.ExecContext(ctx, `DELETE FROM silences WHERE id=?`, id)
		if err != nil {
			return fmt.Errorf("删除静音失败：%w", err)
		}
		changed, err := result.RowsAffected()
		if err != nil {
			return fmt.Errorf("读取静音删除结果失败：%w", err)
		}
		if changed == 0 {
			return fmt.Errorf("静音不存在或已删除：%w", sql.ErrNoRows)
		}
		return nil
	})
}

type NotificationLogEntry struct {
	ID         string `json:"id"`
	AlertID    string `json:"alertId"`
	RuleID     string `json:"ruleId,omitempty"`
	TargetID   string `json:"targetId,omitempty"`
	Summary    string `json:"summary,omitempty"`
	State      string `json:"state"`
	NotifierID string `json:"notifierId"`
	Template   string `json:"template,omitempty"`
	TS         int64  `json:"ts"`
	OK         bool   `json:"ok"`
	Skipped    bool   `json:"skipped"`
	StatusCode int    `json:"statusCode,omitempty"`
	Error      string `json:"error,omitempty"`
	MessageID  string `json:"messageId,omitempty"`
}

func (v *View) ActiveSilences(ctx context.Context, now int64) ([]Silence, error) {
	rows, err := v.db.QueryContext(ctx, `SELECT id,rule_id,target_id,starts_at,ends_at,reason FROM silences WHERE ends_at>? ORDER BY ends_at ASC, id ASC LIMIT 500`, now)
	if err != nil {
		return nil, fmt.Errorf("查询生效中的静音失败：%w", err)
	}
	defer rows.Close()
	items := []Silence{}
	for rows.Next() {
		var item Silence
		if err := rows.Scan(&item.ID, &item.RuleID, &item.TargetID, &item.StartsAt, &item.EndsAt, &item.Reason); err != nil {
			return nil, fmt.Errorf("读取静音字段失败：%w", err)
		}
		items = append(items, item)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("遍历静音列表失败：%w", err)
	}
	return items, nil
}

func (v *View) RecentNotifications(ctx context.Context, limit int) ([]NotificationLogEntry, error) {
	if limit <= 0 {
		limit = 50
	}
	if limit > 200 {
		limit = 200
	}
	rows, err := v.db.QueryContext(ctx, `SELECT n.id,n.alert_id,coalesce(a.rule_id,''),coalesce(a.target_id,''),coalesce(a.summary,''),n.state,n.notifier_id,coalesce(n.template,''),n.ts,n.ok,n.skipped,coalesce(n.status_code,0),coalesce(n.error,''),coalesce(n.message_id,'') FROM notifications n LEFT JOIN alerts a ON a.id=n.alert_id ORDER BY n.ts DESC, n.rowid DESC LIMIT ?`, limit)
	if err != nil {
		return nil, fmt.Errorf("查询通知发送记录失败：%w", err)
	}
	defer rows.Close()
	items := []NotificationLogEntry{}
	for rows.Next() {
		var item NotificationLogEntry
		if err := rows.Scan(&item.ID, &item.AlertID, &item.RuleID, &item.TargetID, &item.Summary, &item.State, &item.NotifierID, &item.Template, &item.TS, &item.OK, &item.Skipped, &item.StatusCode, &item.Error, &item.MessageID); err != nil {
			return nil, fmt.Errorf("读取通知发送记录失败：%w", err)
		}
		items = append(items, item)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("遍历通知发送记录失败：%w", err)
	}
	return items, nil
}
