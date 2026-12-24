// Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor

package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"slices"
	"strings"
	"time"

	"github.com/LFenX/lg-monitor/internal/blueprint"
	"github.com/LFenX/lg-monitor/internal/config"
)

// TaskWatch is a monitor that follows one scheduled task in a collector's task inventory.
type TaskWatch struct {
	Target    string
	Collector string // empty means every collector that reports a task inventory
	Task      string
}

// TaskDetail is what task_status.detail holds: enough to explain the state, nothing about task actions.
type TaskDetail struct {
	Reason     string  `json:"reason"`
	Name       string  `json:"name,omitempty"`
	Enabled    *bool   `json:"enabled,omitempty"`
	LastRun    int64   `json:"lastRun,omitempty"`
	NextRun    int64   `json:"nextRun,omitempty"`
	LastResult *uint32 `json:"lastResult,omitempty"`
}

type taskEntry struct {
	Enabled    bool   `json:"enabled"`
	State      string `json:"state"`
	LastRun    int64  `json:"lastRun"`
	NextRun    int64  `json:"nextRun"`
	LastResult uint32 `json:"lastResult"`
}

type taskScope struct {
	lastSuccess int64
	initialized bool
	failed      bool
}

// A task list this old no longer says anything about the task: the collector stopped reporting.
const taskInventoryStale = 10 * time.Minute

// ConfirmedSamplesSQL keeps current observations raw while history ignores short failure runs.
// Callers aggregate the returned samples, so the read-only result limit cannot discard a brief run.
func ConfirmedSamplesSQL(observations string, gap int64, until int64) string {
	return fmt.Sprintf(`WITH failure_samples AS (%s),
failure_ordered AS (SELECT *, LAG(state) OVER (PARTITION BY collector_id,target_id ORDER BY ts) AS prev_state,
 LAG(ts) OVER (PARTITION BY collector_id,target_id ORDER BY ts) AS prev_ts,
 LEAD(ts,1,%d) OVER (PARTITION BY collector_id,target_id ORDER BY ts) AS next_ts FROM failure_samples),
failure_marked AS (SELECT *, SUM(CASE WHEN state=prev_state AND ts-prev_ts<=%d THEN 0 ELSE 1 END)
 OVER (PARTITION BY collector_id,target_id ORDER BY ts) AS failure_run FROM failure_ordered),
failure_held AS (SELECT *, MIN(ts) OVER (PARTITION BY collector_id,target_id,failure_run) AS run_start,
 MAX(MIN(next_ts,ts+%d)) OVER (PARTITION BY collector_id,target_id,failure_run) AS run_end FROM failure_marked)
SELECT collector_id,target_id,ts,CASE WHEN state='down' AND run_end-run_start<%d THEN 'up' ELSE state END AS state
FROM failure_held`, observations, until, gap, gap, config.FailureConfirmation.Milliseconds())
}

func HealthGap(target config.Target) time.Duration {
	gap := 30 * time.Second
	if target.Task != "" {
		gap = 3 * time.Minute
	}
	for _, probe := range target.Probes {
		if interval, err := probe.Interval.Parse(); err == nil {
			gap = max(gap, 3*interval)
		}
	}
	return gap
}

func HealthSamplesSQL(target config.Target, from, until int64) string {
	condition := fmt.Sprintf("target_id='%s' AND ts>=%d AND ts<=%d", strings.ReplaceAll(target.ID, "'", "''"), from, until)
	table, state, group := "target_status", "state", ""
	if target.Task != "" {
		table = "task_status"
	}
	if blueprint.ProbeOnly(target) {
		table = "probe_results"
		state = "CASE MIN(ok) WHEN 1 THEN 'up' ELSE 'down' END AS state"
		group = " GROUP BY collector_id,target_id,ts"
	}
	observations := `SELECT collector_id,target_id,ts,` + state + ` FROM (` + MonitorSampleRangeSQL(table, condition) + `)` + group
	return ConfirmedSamplesSQL(observations, HealthGap(target).Milliseconds(), until)
}

// MonitorSampleRangeSQL seeks to each collector's rows using the existing
// (collector_id, target_id, ts) index. Walking distinct collector prefixes also
// finds retained samples from collectors that no longer appear in the registry.
func MonitorSampleRangeSQL(source, condition string) string {
	return `WITH RECURSIVE sampled_collectors(id) AS (
 SELECT MIN(collector_id) FROM ` + source + `
 UNION ALL
 SELECT (SELECT MIN(collector_id) FROM ` + source + ` WHERE collector_id>sampled_collectors.id)
 FROM sampled_collectors WHERE id IS NOT NULL
)
SELECT samples.* FROM sampled_collectors CROSS JOIN ` + source + ` AS samples
WHERE samples.collector_id=sampled_collectors.id AND ` + condition
}

func sampledCollectors(ctx context.Context, tx *sql.Tx, source string) ([]string, error) {
	rows, err := tx.QueryContext(ctx, `WITH RECURSIVE sampled_collectors(id) AS (
 SELECT MIN(collector_id) FROM `+source+`
 UNION ALL
 SELECT (SELECT MIN(collector_id) FROM `+source+` WHERE collector_id>sampled_collectors.id)
 FROM sampled_collectors WHERE id IS NOT NULL
) SELECT id FROM sampled_collectors WHERE id IS NOT NULL`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var ids []string
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return nil, err
		}
		ids = append(ids, id)
	}
	return ids, rows.Err()
}

// VisitMonitorSamples reads a history source once in per-(collector, target) time order via covering indexes,
// iterating sorted collectors and targets directly so SQLite never allocates a temporary B-tree for ORDER BY.
// internState avoids per-row string allocations when streaming hundreds of thousands of status samples.
func internState(raw sql.RawBytes) string {
	switch string(raw) {
	case "up":
		return "up"
	case "down":
		return "down"
	case "unknown":
		return "unknown"
	default:
		return string(raw)
	}
}

func (v *View) VisitMonitorSamples(ctx context.Context, source string, ids []string, from, until int64, visit func(string, string, int64, string)) error {
	if len(ids) == 0 {
		return nil
	}
	if source != "target_status" && source != "task_status" && source != "probe_results" {
		return fmt.Errorf("无效的监控历史来源 %q", source)
	}
	unique := slices.Clone(ids)
	slices.Sort(unique)
	unique = slices.Compact(unique)

	tx, err := v.db.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return fmt.Errorf("打开监控历史快照失败：%w", err)
	}
	defer tx.Rollback()

	collectors, err := sampledCollectors(ctx, tx, source)
	if err != nil {
		return fmt.Errorf("查询监控历史采样失败：%w", err)
	}
	if len(collectors) == 0 {
		return nil
	}

	switch source {
	case "target_status", "task_status":
		stmt, err := tx.PrepareContext(ctx, `SELECT ts, state FROM `+source+` WHERE collector_id=? AND target_id=? AND ts>=? AND ts<=? ORDER BY ts`)
		if err != nil {
			return fmt.Errorf("查询监控历史采样失败：%w", err)
		}
		defer stmt.Close()
		for _, collector := range collectors {
			for _, target := range unique {
				rows, err := stmt.QueryContext(ctx, collector, target, from, until)
				if err != nil {
					return fmt.Errorf("查询监控历史采样失败：%w", err)
				}
				var at int64
				var raw sql.RawBytes
				for rows.Next() {
					if err := rows.Scan(&at, &raw); err != nil {
						rows.Close()
						return fmt.Errorf("读取监控历史采样失败：%w", err)
					}
					visit(target, collector, at, internState(raw))
				}
				iterErr := rows.Err()
				rows.Close()
				if iterErr != nil {
					return fmt.Errorf("遍历监控历史采样失败：%w", iterErr)
				}
			}
		}
		return nil
	case "probe_results":
		stmt, err := tx.PrepareContext(ctx, `SELECT ts, ok FROM probe_results WHERE collector_id=? AND target_id=? AND ts>=? AND ts<=? ORDER BY ts`)
		if err != nil {
			return fmt.Errorf("查询监控历史采样失败：%w", err)
		}
		defer stmt.Close()
		for _, collector := range collectors {
			for _, target := range unique {
				rows, err := stmt.QueryContext(ctx, collector, target, from, until)
				if err != nil {
					return fmt.Errorf("查询监控历史采样失败：%w", err)
				}
				var have bool
				var curTS, curOK int64
				flush := func() {
					if !have {
						return
					}
					state := "down"
					if curOK == 1 {
						state = "up"
					}
					visit(target, collector, curTS, state)
					have = false
				}
				for rows.Next() {
					var at, okVal int64
					if err := rows.Scan(&at, &okVal); err != nil {
						rows.Close()
						return fmt.Errorf("读取监控历史采样失败：%w", err)
					}
					if have && at == curTS {
						if okVal == 0 {
							curOK = 0
						}
						continue
					}
					flush()
					curTS, curOK, have = at, okVal, true
				}
				flush()
				iterErr := rows.Err()
				rows.Close()
				if iterErr != nil {
					return fmt.Errorf("遍历监控历史采样失败：%w", iterErr)
				}
			}
		}
		return nil
	}
	return nil
}

// VisitTargetSamples streams one target's samples in ascending time order per collector using covering indexes
// without allocating a temporary B-tree sort.
func (v *View) VisitTargetSamples(ctx context.Context, source, targetID string, from, until int64, visit func(string, int64, string)) error {
	if targetID == "" {
		return nil
	}
	if source != "target_status" && source != "task_status" && source != "probe_results" {
		return fmt.Errorf("无效的监控历史来源 %q", source)
	}
	tx, err := v.db.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return fmt.Errorf("打开目标历史快照失败：%w", err)
	}
	defer tx.Rollback()

	collectors, err := sampledCollectors(ctx, tx, source)
	if err != nil {
		return fmt.Errorf("查询目标历史采样失败：%w", err)
	}
	if len(collectors) == 0 {
		return nil
	}

	switch source {
	case "target_status", "task_status":
		stmt, err := tx.PrepareContext(ctx, `SELECT ts, state FROM `+source+` WHERE collector_id=? AND target_id=? AND ts>=? AND ts<=? ORDER BY ts`)
		if err != nil {
			return fmt.Errorf("查询目标历史采样失败：%w", err)
		}
		defer stmt.Close()
		for _, collector := range collectors {
			rows, err := stmt.QueryContext(ctx, collector, targetID, from, until)
			if err != nil {
				return fmt.Errorf("查询目标历史采样失败：%w", err)
			}
			var at int64
			var raw sql.RawBytes
			for rows.Next() {
				if err := rows.Scan(&at, &raw); err != nil {
					rows.Close()
					return fmt.Errorf("读取目标历史采样失败：%w", err)
				}
				visit(collector, at, internState(raw))
			}
			iterErr := rows.Err()
			rows.Close()
			if iterErr != nil {
				return fmt.Errorf("遍历目标历史采样失败：%w", iterErr)
			}
		}
		return nil
	case "probe_results":
		stmt, err := tx.PrepareContext(ctx, `SELECT ts, ok FROM probe_results WHERE collector_id=? AND target_id=? AND ts>=? AND ts<=? ORDER BY ts`)
		if err != nil {
			return fmt.Errorf("查询目标探测历史采样失败：%w", err)
		}
		defer stmt.Close()
		for _, collector := range collectors {
			rows, err := stmt.QueryContext(ctx, collector, targetID, from, until)
			if err != nil {
				return fmt.Errorf("查询目标探测历史采样失败：%w", err)
			}
			var have bool
			var curTS, curOK int64
			flush := func() {
				if !have {
					return
				}
				state := "down"
				if curOK == 1 {
					state = "up"
				}
				visit(collector, curTS, state)
				have = false
			}
			for rows.Next() {
				var at, okVal int64
				if err := rows.Scan(&at, &okVal); err != nil {
					rows.Close()
					return fmt.Errorf("读取目标探测历史采样失败：%w", err)
				}
				if have && at == curTS {
					if okVal == 0 {
						curOK = 0
					}
					continue
				}
				flush()
				curTS, curOK, have = at, okVal, true
			}
			flush()
			iterErr := rows.Err()
			rows.Close()
			if iterErr != nil {
				return fmt.Errorf("遍历目标探测历史采样失败：%w", iterErr)
			}
		}
		return nil
	}
	return nil
}

// TargetSampleReason fetches the reason recorded at one specific failure sample without scanning healthy rows.
func (v *View) TargetSampleReason(ctx context.Context, source, collectorID, targetID string, ts int64) (string, error) {
	var query string
	switch source {
	case "target_status", "task_status":
		query = `SELECT COALESCE(json_extract(detail, '$.reason'), '') FROM ` + source + ` WHERE collector_id=? AND target_id=? AND ts=? LIMIT 1`
	case "probe_results":
		query = `SELECT COALESCE(MAX(COALESCE(error, '')), '') FROM probe_results WHERE collector_id=? AND target_id=? AND ts=?`
	default:
		return "", fmt.Errorf("无效的监控历史来源 %q", source)
	}
	var reason string
	err := v.db.QueryRowContext(ctx, query, collectorID, targetID, ts).Scan(&reason)
	if err == sql.ErrNoRows {
		return "", nil
	}
	if err != nil {
		return "", fmt.Errorf("读取采样原因失败：%w", err)
	}
	return reason, nil
}

// TargetSampleReasons fetches opening failure reasons for multiple samples in batched point lookups.
// collectorIDs, targetIDs, and timestamps must have equal length; the returned slice matches their order.
func (v *View) TargetSampleReasons(ctx context.Context, source string, collectorIDs []string, targetIDs []string, timestamps []int64) ([]string, error) {
	if source != "target_status" && source != "task_status" && source != "probe_results" {
		return nil, fmt.Errorf("无效的监控历史来源 %q", source)
	}
	n := len(collectorIDs)
	if n != len(targetIDs) || n != len(timestamps) {
		return nil, fmt.Errorf("采样原因批量查询参数长度不一致")
	}
	if n == 0 {
		return nil, nil
	}
	type sampleReasonKey struct {
		collector, target string
		ts                int64
	}
	unique := make([]sampleReasonKey, 0, n)
	seen := make(map[sampleReasonKey]struct{}, n)
	for i := range n {
		k := sampleReasonKey{collector: collectorIDs[i], target: targetIDs[i], ts: timestamps[i]}
		if _, ok := seen[k]; !ok {
			seen[k] = struct{}{}
			unique = append(unique, k)
		}
	}
	found := make(map[sampleReasonKey]string, len(unique))
	const chunkSize = 250
	for start := 0; start < len(unique); start += chunkSize {
		chunk := unique[start:min(len(unique), start+chunkSize)]
		var sb strings.Builder
		sb.WriteString(`WITH keys(collector_id, target_id, ts) AS (VALUES `)
		args := make([]any, 0, len(chunk)*3)
		for i, k := range chunk {
			if i > 0 {
				sb.WriteByte(',')
			}
			sb.WriteString(`(?,?,?)`)
			args = append(args, k.collector, k.target, k.ts)
		}
		sb.WriteByte(')')
		switch source {
		case "target_status", "task_status":
			sb.WriteString(` SELECT t.collector_id, t.target_id, t.ts, COALESCE(json_extract(t.detail, '$.reason'), '') FROM keys k JOIN `)
			sb.WriteString(source)
			sb.WriteString(` t ON t.collector_id=k.collector_id AND t.target_id=k.target_id AND t.ts=k.ts`)
		case "probe_results":
			sb.WriteString(` SELECT p.collector_id, p.target_id, p.ts, COALESCE(MAX(COALESCE(p.error, '')), '') FROM keys k JOIN probe_results p ON p.collector_id=k.collector_id AND p.target_id=k.target_id AND p.ts=k.ts GROUP BY p.collector_id, p.target_id, p.ts`)
		}
		rows, err := v.db.QueryContext(ctx, sb.String(), args...)
		if err != nil {
			return nil, fmt.Errorf("批量读取采样原因失败：%w", err)
		}
		for rows.Next() {
			var k sampleReasonKey
			var reason string
			if err := rows.Scan(&k.collector, &k.target, &k.ts, &reason); err != nil {
				rows.Close()
				return nil, fmt.Errorf("读取批量采样原因失败：%w", err)
			}
			found[k] = reason
		}
		iterErr := rows.Err()
		rows.Close()
		if iterErr != nil {
			return nil, fmt.Errorf("遍历批量采样原因失败：%w", iterErr)
		}
	}
	out := make([]string, n)
	for i := range n {
		out[i] = found[sampleReasonKey{collector: collectorIDs[i], target: targetIDs[i], ts: timestamps[i]}]
	}
	return out, nil
}

func healthTargetSource(target config.Target) string {
	if blueprint.ProbeOnly(target) {
		return "probe_results"
	}
	if target.Task != "" {
		return "task_status"
	}
	return "target_status"
}

func healthTargetsEqual(a, b []config.Target) bool {
	if len(a) != len(b) {
		return false
	}
	sameOrder := true
	for i := range a {
		if a[i].ID != b[i].ID || healthTargetSource(a[i]) != healthTargetSource(b[i]) || HealthGap(a[i]) != HealthGap(b[i]) {
			sameOrder = false
			break
		}
	}
	if sameOrder {
		return true
	}
	type spec struct {
		source string
		gap    time.Duration
	}
	want := make(map[string]spec, len(a))
	for _, t := range a {
		want[t.ID] = spec{source: healthTargetSource(t), gap: HealthGap(t)}
	}
	if len(want) != len(b) {
		return false
	}
	for _, t := range b {
		s, ok := want[t.ID]
		if !ok || s.source != healthTargetSource(t) || s.gap != HealthGap(t) {
			return false
		}
	}
	return true
}

func (s *Store) SetHealthTargets(targets []config.Target) {
	s.tasksMu.Lock()
	changed := !healthTargetsEqual(s.healthTargets, targets)
	s.healthTargets = slices.Clone(targets)
	s.tasksMu.Unlock()
	if changed {
		s.rollupMu.Lock()
		s.lastRollup = 0
		s.rollupMu.Unlock()
	}
}

// statusRollupEvery spaces out the hourly recomputation; the newest hour only has to be roughly current.
const statusRollupEvery = 5 * time.Minute

func (s *Store) SetTaskWatches(items []TaskWatch) {
	s.tasksMu.Lock()
	s.tasks = slices.Clone(items)
	s.tasksMu.Unlock()
}

func (s *Store) taskWatches() []TaskWatch {
	s.tasksMu.RLock()
	defer s.tasksMu.RUnlock()
	return slices.Clone(s.tasks)
}

// evaluateTask turns one inventory observation into a monitor state with a plain reason.
func evaluateTask(entry *taskEntry, name string, scope taskScope, found bool, now int64) (string, TaskDetail) {
	switch {
	case !scope.initialized && !found:
		return "unknown", TaskDetail{Reason: "还没有读到这台电脑的计划任务"}
	case scope.lastSuccess > 0 && now-scope.lastSuccess > taskInventoryStale.Milliseconds():
		return "unknown", TaskDetail{Reason: "这台电脑的计划任务清单超过 10 分钟没有更新"}
	case !found && scope.failed:
		return "unknown", TaskDetail{Reason: "读取这台电脑的计划任务失败"}
	case !found:
		return "down", TaskDetail{Reason: "找不到这个计划任务，可能已被删除或改名"}
	}
	enabled, result := entry.Enabled, entry.LastResult
	detail := TaskDetail{Name: name, Enabled: &enabled, LastRun: entry.LastRun, NextRun: entry.NextRun, LastResult: &result}
	if !entry.Enabled {
		detail.Reason = "任务已被禁用"
		return "down", detail
	}
	detail.Reason = config.TaskStatusText(entry.State, entry.LastResult)
	if config.TaskHealthy(entry.State, entry.LastResult) {
		return "up", detail
	}
	return "down", detail
}

type healthWriteEntry struct {
	seq   uint64
	minTS int64
}

// recordHealthWrite tracks the earliest sample timestamp committed in each health write batch so
// incremental history caches know the exact lower bound to re-read (including late backfills).
func (s *Store) recordHealthWrite(minTS int64) {
	s.healthWritesMu.Lock()
	s.healthWriteSeq++
	seq := s.healthWriteSeq
	s.healthWriteRing[seq%uint64(len(s.healthWriteRing))] = healthWriteEntry{seq: seq, minTS: minTS}
	s.healthWritesMu.Unlock()
}

// HealthWriteWatermark reports the current health write sequence and the minimum timestamp among
// batches committed after sinceSeq. ok is false if more batches occurred than the ring retains.
func (s *Store) HealthWriteWatermark(sinceSeq uint64) (minTS int64, curSeq uint64, ok bool) {
	s.healthWritesMu.Lock()
	defer s.healthWritesMu.Unlock()
	curSeq = s.healthWriteSeq
	if sinceSeq > curSeq {
		return 0, curSeq, false
	}
	if sinceSeq == curSeq {
		return 0, curSeq, true
	}
	ringLen := uint64(len(s.healthWriteRing))
	if curSeq-sinceSeq > ringLen {
		return 0, curSeq, false
	}
	for seq := sinceSeq + 1; seq <= curSeq; seq++ {
		entry := s.healthWriteRing[seq%ringLen]
		if entry.seq != seq {
			return 0, curSeq, false
		}
		if entry.minTS > 0 && (minTS == 0 || entry.minTS < minTS) {
			minTS = entry.minTS
		}
	}
	return minTS, curSeq, true
}

func (s *Store) recordTasks(ctx context.Context, now int64) error {
	watches := s.taskWatches()
	if len(watches) == 0 {
		return nil
	}
	wrote := false
	return s.maintenanceOperationWithPostCommit(ctx, func(ctx context.Context, tx *sql.Tx) error {
		scopes := map[string]taskScope{}
		rows, err := tx.QueryContext(ctx, `SELECT collector_id,last_success,initialized,error_code FROM inventory_scopes WHERE kind='tasks'`)
		if err != nil {
			return fmt.Errorf("读取计划任务清单状态失败：%w", err)
		}
		for rows.Next() {
			var collector, code string
			var success int64
			var initialized bool
			if err := rows.Scan(&collector, &success, &initialized, &code); err != nil {
				rows.Close()
				return fmt.Errorf("读取计划任务清单状态字段失败：%w", err)
			}
			current := scopes[collector]
			current.lastSuccess = max(current.lastSuccess, success)
			current.initialized = current.initialized || initialized
			current.failed = current.failed || code != ""
			scopes[collector] = current
		}
		rows.Close()
		if err := rows.Err(); err != nil {
			return fmt.Errorf("遍历计划任务清单状态失败：%w", err)
		}
		insert, err := tx.PrepareContext(ctx, `INSERT INTO task_status(collector_id,target_id,ts,state,detail) VALUES(?,?,?,?,?) ON CONFLICT(collector_id,target_id,ts) DO UPDATE SET state=excluded.state,detail=excluded.detail`)
		if err != nil {
			return fmt.Errorf("准备计划任务状态写入失败：%w", err)
		}
		defer insert.Close()
		for _, watch := range watches {
			collectors := []string{watch.Collector}
			if watch.Collector == "" {
				collectors = collectors[:0]
				for collector := range scopes {
					collectors = append(collectors, collector)
				}
				slices.Sort(collectors)
			}
			for _, collector := range collectors {
				var raw, name string
				err := tx.QueryRowContext(ctx, `SELECT detail,name FROM inventory_current WHERE collector_id=? AND kind='tasks' AND id=? LIMIT 1`, collector, config.TaskID(watch.Task)).Scan(&raw, &name)
				found := err == nil
				if err != nil && err != sql.ErrNoRows {
					return fmt.Errorf("读取计划任务 %s 失败：%w", watch.Task, err)
				}
				var entry taskEntry
				if found && json.Unmarshal([]byte(raw), &entry) != nil {
					found = false
				}
				state, detail := evaluateTask(&entry, name, scopes[collector], found, now)
				data, _ := json.Marshal(detail)
				if _, err := insert.ExecContext(ctx, collector, watch.Target, now, state, string(data)); err != nil {
					return fmt.Errorf("保存计划任务状态失败：%w", err)
				}
				wrote = true
			}
		}
		return nil
	}, func() {
		if wrote {
			s.recordHealthWrite(now)
		}
	})
}

type statusPair struct {
	collector, target string
}

type statusHourKey struct {
	collector, target string
	bucket            int64
}

type statusHourAgg struct {
	up, total int64
	worst     int64
}

type statusHourStream struct {
	collector, target string
	start, now, gap   int64
	confirm           int64
	agg               map[statusHourKey]*statusHourAgg

	hasRun    bool
	state     string
	runStart  int64
	lastTS    int64
	confirmed bool
	pendingTS []int64
}

func (st *statusHourStream) reset(collector, target string, gap int64) {
	st.collector = collector
	st.target = target
	st.gap = gap
	st.hasRun = false
	st.state = ""
	st.runStart = 0
	st.lastTS = 0
	st.confirmed = false
	st.pendingTS = st.pendingTS[:0]
}

func (st *statusHourStream) record(ts int64, state string) {
	if ts < st.start {
		return
	}
	bucket := (ts / hourMS) * hourMS
	key := statusHourKey{collector: st.collector, target: st.target, bucket: bucket}
	entry := st.agg[key]
	if entry == nil {
		entry = &statusHourAgg{worst: 2}
		st.agg[key] = entry
	}
	switch state {
	case "up":
		entry.up++
		entry.total++
	case "down":
		entry.total++
		entry.worst = 0
	default:
		if entry.worst > 1 {
			entry.worst = 1
		}
	}
}

func (st *statusHourStream) finishRun(nextTS int64) {
	if !st.hasRun {
		return
	}
	if st.state == "down" && !st.confirmed {
		runEnd := min(nextTS, st.lastTS+st.gap)
		effective := "down"
		if runEnd-st.runStart < st.confirm {
			effective = "up"
		}
		for _, ts := range st.pendingTS {
			st.record(ts, effective)
		}
		st.pendingTS = st.pendingTS[:0]
	}
	st.hasRun = false
}

func (st *statusHourStream) push(ts int64, state string) {
	if !st.hasRun {
		st.hasRun = true
		st.state = state
		st.runStart = ts
		st.lastTS = ts
		st.confirmed = state != "down"
		st.pendingTS = st.pendingTS[:0]
	} else if state != st.state || ts-st.lastTS > st.gap {
		st.finishRun(ts)
		st.hasRun = true
		st.state = state
		st.runStart = ts
		st.lastTS = ts
		st.confirmed = state != "down"
		st.pendingTS = st.pendingTS[:0]
	} else {
		st.lastTS = ts
	}
	if st.state == "down" && !st.confirmed {
		if ts-st.runStart >= st.confirm {
			st.confirmed = true
			for _, pts := range st.pendingTS {
				st.record(pts, "down")
			}
			st.pendingTS = st.pendingTS[:0]
			st.record(ts, "down")
		} else if ts >= st.start {
			st.pendingTS = append(st.pendingTS, ts)
		}
	} else {
		st.record(ts, st.state)
	}
}

func sampledPairs(ctx context.Context, tx *sql.Tx, source string) ([]statusPair, error) {
	rows, err := tx.QueryContext(ctx, `WITH RECURSIVE
cols(collector_id) AS (
  SELECT MIN(collector_id) FROM `+source+`
  UNION ALL
  SELECT (SELECT MIN(collector_id) FROM `+source+` WHERE collector_id > cols.collector_id)
  FROM cols WHERE collector_id IS NOT NULL
),
pairs(collector_id, target_id) AS (
  SELECT c.collector_id, (SELECT MIN(target_id) FROM `+source+` WHERE collector_id = c.collector_id)
  FROM cols c WHERE c.collector_id IS NOT NULL
  UNION ALL
  SELECT p.collector_id, (SELECT MIN(target_id) FROM `+source+` WHERE collector_id = p.collector_id AND target_id > p.target_id)
  FROM pairs p WHERE p.target_id IS NOT NULL
)
SELECT collector_id, target_id FROM pairs WHERE target_id IS NOT NULL ORDER BY collector_id, target_id`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var pairs []statusPair
	for rows.Next() {
		var p statusPair
		if err := rows.Scan(&p.collector, &p.target); err != nil {
			return nil, err
		}
		pairs = append(pairs, p)
	}
	return pairs, rows.Err()
}

// rollupStatus rebuilds the hourly health of recent hours from raw states, so 30-day bars
// outlive the 24 hours of raw data. Task monitors use their recorded task state instead of
// the collector's view of their placeholder match.
func (s *Store) rollupStatus(ctx context.Context, now int64) error {
	s.rollupMu.Lock()
	due := now-s.lastRollup >= statusRollupEvery.Milliseconds()
	firstRun := s.lastRollup == 0
	s.rollupMu.Unlock()
	if !due {
		return nil
	}
	tasks := map[string]bool{}
	for _, watch := range s.taskWatches() {
		tasks[watch.Target] = true
	}
	s.tasksMu.RLock()
	healthTargets := slices.Clone(s.healthTargets)
	s.tasksMu.RUnlock()
	s.retentionMu.RLock()
	raw := s.retention.Raw
	s.retentionMu.RUnlock()

	// Compute hourly aggregates in a single read-only WAL snapshot via covering indexes and a
	// streaming Go state machine, eliminating multi-CTE window functions and retired-target full scans.
	readTx, err := s.maintenanceView.db.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return fmt.Errorf("打开小时状态汇总快照失败：%w", err)
	}
	defer readTx.Rollback()

	start := floorBucket(now-3*hourMS, hourMS)
	var seeded bool
	if err := readTx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM status_hour)`).Scan(&seeded); err != nil {
		return fmt.Errorf("检查小时状态汇总失败：%w", err)
	}
	if !seeded || firstRun {
		start = floorBucket(now-raw.Milliseconds(), hourMS) + hourMS
	}

	type activeSpec struct {
		source string
		gap    int64
	}
	activeSpecs := make(map[string]activeSpec, len(healthTargets))
	var probeOnlyTargets []string
	maxGap := 3 * time.Minute
	for _, target := range healthTargets {
		gap := HealthGap(target)
		if gap > maxGap {
			maxGap = gap
		}
		src := healthTargetSource(target)
		if _, exists := activeSpecs[target.ID]; !exists && src == "probe_results" {
			probeOnlyTargets = append(probeOnlyTargets, target.ID)
		}
		activeSpecs[target.ID] = activeSpec{source: src, gap: gap.Milliseconds()}
	}
	slices.Sort(probeOnlyTargets)

	lookbackSpan := max(4*time.Minute, maxGap+config.FailureConfirmation)
	lookback := start - lookbackSpan.Milliseconds()

	stream := statusHourStream{
		start:   start,
		now:     now,
		confirm: config.FailureConfirmation.Milliseconds(),
		agg:     make(map[statusHourKey]*statusHourAgg),
	}

	streamStateTable := func(table string, retiredGap int64, skipRetiredTask bool) error {
		pairs, err := sampledPairs(ctx, readTx, table)
		if err != nil {
			return fmt.Errorf("扫描 %s 监控对失败：%w", table, err)
		}
		if len(pairs) == 0 {
			return nil
		}
		stmt, err := readTx.PrepareContext(ctx, `SELECT ts, state FROM `+table+` WHERE collector_id=? AND target_id=? AND ts>=? AND ts<=? ORDER BY ts`)
		if err != nil {
			return fmt.Errorf("准备 %s 汇总查询失败：%w", table, err)
		}
		defer stmt.Close()
		for _, pair := range pairs {
			var gap int64
			if spec, isActive := activeSpecs[pair.target]; isActive {
				if spec.source != table {
					continue
				}
				gap = spec.gap
			} else {
				if skipRetiredTask && tasks[pair.target] {
					continue
				}
				gap = retiredGap
			}
			rows, err := stmt.QueryContext(ctx, pair.collector, pair.target, lookback, now)
			if err != nil {
				return fmt.Errorf("计算小时状态汇总失败：%w", err)
			}
			stream.reset(pair.collector, pair.target, gap)
			var at int64
			var rawState sql.RawBytes
			for rows.Next() {
				if scanErr := rows.Scan(&at, &rawState); scanErr != nil {
					rows.Close()
					return fmt.Errorf("读取小时状态汇总失败：%w", scanErr)
				}
				stream.push(at, internState(rawState))
			}
			iterErr := rows.Err()
			rows.Close()
			if iterErr != nil {
				return fmt.Errorf("遍历小时状态汇总失败：%w", iterErr)
			}
			stream.finishRun(now)
		}
		return nil
	}

	if err := streamStateTable("target_status", (30 * time.Second).Milliseconds(), true); err != nil {
		return err
	}
	if err := streamStateTable("task_status", (3 * time.Minute).Milliseconds(), false); err != nil {
		return err
	}

	if len(probeOnlyTargets) > 0 {
		collectors, err := sampledCollectors(ctx, readTx, "probe_results")
		if err != nil {
			return fmt.Errorf("扫描 probe_results 采集器失败：%w", err)
		}
		if len(collectors) > 0 {
			stmt, err := readTx.PrepareContext(ctx, `SELECT ts, ok FROM probe_results WHERE collector_id=? AND target_id=? AND ts>=? AND ts<=? ORDER BY ts`)
			if err != nil {
				return fmt.Errorf("准备 probe_results 汇总查询失败：%w", err)
			}
			defer stmt.Close()
			for _, collectorID := range collectors {
				for _, targetID := range probeOnlyTargets {
					gap := activeSpecs[targetID].gap
					rows, err := stmt.QueryContext(ctx, collectorID, targetID, lookback, now)
					if err != nil {
						return fmt.Errorf("计算小时状态汇总失败：%w", err)
					}
					stream.reset(collectorID, targetID, gap)
					var have bool
					var curTS, curOK int64
					flushProbe := func() {
						if !have {
							return
						}
						state := "down"
						if curOK == 1 {
							state = "up"
						}
						stream.push(curTS, state)
						have = false
					}
					for rows.Next() {
						var at, okVal int64
						if scanErr := rows.Scan(&at, &okVal); scanErr != nil {
							rows.Close()
							return fmt.Errorf("读取小时状态汇总失败：%w", scanErr)
						}
						if have && at == curTS {
							if okVal == 0 {
								curOK = 0
							}
							continue
						}
						flushProbe()
						curTS, curOK, have = at, okVal, true
					}
					flushProbe()
					iterErr := rows.Err()
					rows.Close()
					if iterErr != nil {
						return fmt.Errorf("遍历小时状态汇总失败：%w", iterErr)
					}
					stream.finishRun(now)
				}
			}
		}
	}
	_ = readTx.Rollback()

	type statusHourRow struct {
		collector, target string
		bucket, up, total int64
		worst             int64
	}
	computed := make([]statusHourRow, 0, len(stream.agg))
	for k, v := range stream.agg {
		computed = append(computed, statusHourRow{
			collector: k.collector,
			target:    k.target,
			bucket:    k.bucket,
			up:        v.up,
			total:     v.total,
			worst:     v.worst,
		})
	}
	slices.SortFunc(computed, func(a, b statusHourRow) int {
		if a.collector != b.collector {
			return strings.Compare(a.collector, b.collector)
		}
		if a.target != b.target {
			return strings.Compare(a.target, b.target)
		}
		if a.bucket < b.bucket {
			return -1
		}
		if a.bucket > b.bucket {
			return 1
		}
		return 0
	})

	err = s.maintenanceOperation(ctx, func(ctx context.Context, tx *sql.Tx) error {
		if _, err := tx.ExecContext(ctx, `DELETE FROM status_hour WHERE ts>=?`, start); err != nil {
			return fmt.Errorf("替换小时状态汇总失败：%w", err)
		}
		if len(computed) == 0 {
			return nil
		}
		stmt, err := tx.PrepareContext(ctx, `INSERT INTO status_hour(collector_id,target_id,ts,up,total,worst,confirmation_ms) VALUES(?,?,?,?,?,?,60000)`)
		if err != nil {
			return fmt.Errorf("准备小时状态汇总写入失败：%w", err)
		}
		defer stmt.Close()
		for _, r := range computed {
			if _, err := stmt.ExecContext(ctx, r.collector, r.target, r.bucket, r.up, r.total, r.worst); err != nil {
				return fmt.Errorf("保存小时状态汇总失败：%w", err)
			}
		}
		return nil
	})
	if err == nil {
		s.rollupMu.Lock()
		s.lastRollup = now
		s.rollupMu.Unlock()
	}
	return err
}
