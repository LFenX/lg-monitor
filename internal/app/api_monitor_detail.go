// Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor

package app

import (
	"cmp"
	"context"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/LFenX/lg-monitor/internal/api"
	"github.com/LFenX/lg-monitor/internal/blueprint"
	"github.com/LFenX/lg-monitor/internal/config"
	"github.com/LFenX/lg-monitor/internal/rules"
	"github.com/LFenX/lg-monitor/internal/store"
)

const (
	detailSlots   = 96
	detailSlot    = 15 * time.Minute
	detailDays    = 30
	detailEvents  = 50
	stateWorstSQL = `MIN(CASE state WHEN 'down' THEN 0 WHEN 'up' THEN 2 ELSE 1 END)`
)

var worstName = map[int64]string{0: "down", 1: "unknown", 2: "up"}

func number(value any) (float64, bool) {
	switch typed := value.(type) {
	case int64:
		return float64(typed), true
	case float64:
		return typed, true
	}
	return 0, false
}

func percent(up, total float64) *float64 {
	if total <= 0 {
		return nil
	}
	value := up * 100 / total
	return &value
}

func healthGap(target config.Target) time.Duration {
	return store.HealthGap(target)
}

func confirmedHealthSource(target config.Target, from, until int64) string {
	return store.HealthSamplesSQL(target, from, until)
}

// healthSource names the table that says whether a target is healthy, matching history().
func healthSource(target config.Target) string {
	switch {
	case target.Task != "":
		return "task_status"
	case blueprint.ProbeOnly(target):
		return "probe_results"
	}
	return "target_status"
}

func ruleText(rule config.Rule) string {
	hold := string(rule.For)
	if rule.Type != "cert_expiry" && rule.Type != "eventlog" {
		if duration, err := rule.For.Parse(); err == nil && duration < config.FailureConfirmation {
			hold = "1m"
		}
	}
	if hold == "" || hold == "0s" {
		hold = "立即"
	} else {
		hold = "持续 " + hold + " 后"
	}
	switch rule.Type {
	case "process_absent":
		return "进程消失" + hold + "告警"
	case "port_closed":
		return "端口不再监听" + hold + "告警"
	case "probe_failed":
		return "无法访问" + hold + "告警"
	case "service_stopped":
		return "Windows 服务停止" + hold + "告警"
	case "cert_expiry":
		within := string(rule.Within)
		if within == "" {
			within = "14d"
		}
		return "HTTPS 证书剩余不到 " + strings.TrimSuffix(within, "d") + " 天时提醒"
	case "script_failed":
		return "脚本探测报错" + hold + "告警"
	}
	return cmp.Or(rule.Name, rule.ID)
}

func notifierName(cfg *config.Config, id string) string {
	for _, channel := range cfg.Notifiers {
		if channel.ID != id {
			continue
		}
		switch channel.Type {
		case "toast":
			return "本机 Windows 通知"
		case "feishu_app", "feishu_webhook":
			return "飞书 " + cmp.Or(channel.ChatName, channel.ID)
		}
		return "Webhook " + channel.ID
	}
	return id
}

// bind inlines named values: target IDs only contain [a-z0-9-] and the rest are integers,
// and the read-only query helper accepts only its panel parameters.
func bind(query string, values map[string]any) string {
	for name, value := range values {
		text := ""
		switch typed := value.(type) {
		case string:
			text = "'" + strings.ReplaceAll(typed, "'", "''") + "'"
		case int64:
			text = strconv.FormatInt(typed, 10)
		}
		query = strings.ReplaceAll(query, ":"+name, text)
	}
	return query
}

type targetSampleVisitor interface {
	VisitTargetSamples(ctx context.Context, source, targetID string, from, until int64, visit func(collector string, ts int64, state string)) error
	TargetSampleReason(ctx context.Context, source, collectorID, targetID string, ts int64) (string, error)
}

type targetAlertHistoryReader interface {
	AlertHistoryForTargets(ctx context.Context, targetIDs []string, state string, since int64) ([]rules.Alert, error)
}

type targetSampleReasonsReader interface {
	TargetSampleReasons(ctx context.Context, source string, collectorIDs []string, targetIDs []string, timestamps []int64) ([]string, error)
}

const monitorDetailCacheTTL = 5 * time.Second

func (b *APIBackend) alertHistoryForTargets(ctx context.Context, targetIDs []string, state string, since int64) ([]rules.Alert, error) {
	if len(targetIDs) > 0 {
		if fast, ok := b.options.Read.(targetAlertHistoryReader); ok {
			return fast.AlertHistoryForTargets(ctx, targetIDs, state, since)
		}
	}
	return b.options.Read.AlertHistory(ctx, state, since)
}

func batchTargetSampleReasons(ctx context.Context, visitor targetSampleVisitor, source, targetID string, runs []downRun) ([]string, error) {
	if len(runs) == 0 {
		return nil, nil
	}
	if batch, ok := visitor.(targetSampleReasonsReader); ok {
		collectors := make([]string, len(runs))
		targets := make([]string, len(runs))
		timestamps := make([]int64, len(runs))
		for i, run := range runs {
			collectors[i] = run.collector
			targets[i] = targetID
			timestamps[i] = run.start
		}
		reasons, err := batch.TargetSampleReasons(ctx, source, collectors, targets, timestamps)
		if err != nil {
			return nil, err
		}
		if len(reasons) == len(runs) {
			return reasons, nil
		}
	}
	reasons := make([]string, len(runs))
	for i, run := range runs {
		reason, err := visitor.TargetSampleReason(ctx, source, run.collector, targetID, run.start)
		if err != nil {
			return nil, err
		}
		reasons[i] = reason
	}
	return reasons, nil
}

func cloneMonitorDetail(d api.MonitorDetail) api.MonitorDetail {
	d.Lineage = slices.Clone(d.Lineage)
	d.Children = slices.Clone(d.Children)
	d.Boards = slices.Clone(d.Boards)
	d.Events = slices.Clone(d.Events)
	d.Incidents = slices.Clone(d.Incidents)
	d.Rules = slices.Clone(d.Rules)
	return d
}

func (b *APIBackend) monitorDetail(ctx context.Context, cfg *config.Config, id string) (any, error) {
	targets := targetIndex(cfg)
	if _, ok := targets[id]; !ok {
		return nil, missingAPI("监控 " + id + " 不存在，先调用 list_monitors 核对 ID")
	}
	now := b.options.Now()
	ver := b.readCacheVersion()
	cfgRev := b.configRev(cfg)
	b.detailMu.Lock()
	if cached, ok := b.details[id]; ok && cached.ver == ver && cached.cfg.SameRevision(cfg) {
		if age := now.Sub(cached.at); age > 0 && age < monitorDetailCacheTTL {
			hit := cached.detail
			b.detailMu.Unlock()
			return cloneMonitorDetail(hit), nil
		}
	}
	b.detailMu.Unlock()

	key := monitorDetailFlightKey{id: id, ver: ver, cfgRev: cfgRev}
	detail, err := b.detailFlight.Do(ctx, key, 15*time.Second, func(fctx context.Context) (api.MonitorDetail, error) {
		ts := b.options.Now()
		b.detailMu.Lock()
		if cached, ok := b.details[id]; ok && cached.ver == ver && cached.cfg.SameRevision(cfg) {
			if age := ts.Sub(cached.at); age > 0 && age < monitorDetailCacheTTL {
				hit := cached.detail
				b.detailMu.Unlock()
				return hit, nil
			}
		}
		b.detailMu.Unlock()

		computed, err := b.computeMonitorDetail(fctx, cfg, targets, id)
		if err != nil {
			return api.MonitorDetail{}, err
		}
		if b.readCacheVersion() == ver && b.configRev(cfg) == cfgRev {
			b.detailMu.Lock()
			if b.readCacheVersion() == ver && b.configRev(cfg) == cfgRev {
				if b.details == nil || len(b.details) >= 128 {
					b.details = map[string]cachedMonitorDetail{}
				}
				b.details[id] = cachedMonitorDetail{at: ts, cfg: cfg, ver: ver, detail: computed}
			}
			b.detailMu.Unlock()
		}
		return computed, nil
	})
	if err != nil {
		return nil, err
	}
	return cloneMonitorDetail(detail), nil
}

func (b *APIBackend) latestProbeAndCert(ctx context.Context, targetID string, since int64) (*float64, int64, error) {
	// Per-collector reverse index seeks stop after the single newest row per collector
	// instead of scanning and sorting all 24h probe rows twice.
	const query = `WITH RECURSIVE cols(id) AS (
  SELECT MIN(collector_id) FROM probe_results
  UNION ALL
  SELECT (SELECT MIN(collector_id) FROM probe_results WHERE collector_id > cols.id)
  FROM cols WHERE id IS NOT NULL
),
ok_pick(rid) AS (
  SELECT (SELECT rowid FROM probe_results p WHERE p.collector_id = cols.id AND p.target_id = :target AND p.ts >= :since AND p.ok = 1 ORDER BY p.ts DESC LIMIT 1)
  FROM cols WHERE id IS NOT NULL
),
cert_pick(rid) AS (
  SELECT (SELECT rowid FROM probe_results p WHERE p.collector_id = cols.id AND p.target_id = :target AND p.ts >= :since AND p.tls_not_after IS NOT NULL ORDER BY p.ts DESC LIMIT 1)
  FROM cols WHERE id IS NOT NULL
)
SELECT
  (SELECT latency_ms FROM probe_results WHERE rowid IN (SELECT rid FROM ok_pick WHERE rid IS NOT NULL) ORDER BY ts DESC LIMIT 1),
  (SELECT tls_not_after FROM probe_results WHERE rowid IN (SELECT rid FROM cert_pick WHERE rid IS NOT NULL) ORDER BY ts DESC LIMIT 1)`
	rows, err := b.options.SQL.Query(ctx, bind(query, map[string]any{"target": targetID, "since": since}))
	if err != nil {
		return nil, 0, err
	}
	if len(rows.Rows) == 0 {
		return nil, 0, nil
	}
	var latencyNow *float64
	if latest, ok := number(rows.Rows[0][0]); ok {
		latencyNow = &latest
	}
	certExpiresAt, _ := rows.Rows[0][1].(int64)
	return latencyNow, certExpiresAt, nil
}

func (b *APIBackend) computeMonitorDetail(ctx context.Context, cfg *config.Config, targets map[string]config.Target, id string) (api.MonitorDetail, error) {
	target := targets[id]
	monitors, err := b.monitors(ctx, cfg)
	if err != nil {
		return api.MonitorDetail{}, err
	}
	byID := make(map[string]api.Monitor, len(monitors))
	for _, item := range monitors {
		byID[item.ID] = item
	}
	detail := api.MonitorDetail{Monitor: byID[id], Lineage: []api.MonitorRef{}, Children: []api.Monitor{}, Boards: []api.BoardRef{}, Latency: []api.LatencyPoint{}, Events: []api.MonitorEvent{}, Incidents: []api.MonitorIncident{}, Rules: []api.MonitorRuleDetail{}}
	above := ancestors(targets, id)
	for index := len(above) - 1; index >= 0; index-- {
		parent := byID[above[index]]
		detail.Lineage = append(detail.Lineage, api.MonitorRef{ID: parent.ID, Name: parent.Name, Overall: parent.Overall})
	}
	if tree := boardItems(cfg, config.Board{Monitors: []string{id}}, monitors); len(tree) > 1 {
		detail.Children = tree[1:]
	}
	lineage := append([]string{id}, above...)
	for _, board := range cfg.Boards {
		if slices.ContainsFunc(lineage, func(item string) bool { return slices.Contains(board.Monitors, item) }) {
			detail.Boards = append(detail.Boards, api.BoardRef{ID: board.ID, Name: board.Name})
		}
	}
	for _, rule := range cfg.Rules {
		if rule.Target != id {
			continue
		}
		item := api.MonitorRuleDetail{ID: rule.ID, Type: rule.Type, Severity: rule.Severity, Text: ruleText(rule), Notify: []string{}}
		if rule.Type == "sql" && target.Task != "" {
			item.Text = "计划任务上次运行失败、被禁用或找不到时告警"
		}
		for _, channel := range rule.Notify {
			item.Notify = append(item.Notify, notifierName(cfg, channel))
		}
		detail.Rules = append(detail.Rules, item)
	}

	now := b.options.Now()
	nowMS := now.UnixMilli()
	since := now.Add(-detailSlots * detailSlot).UnixMilli()
	span := detailSlot.Milliseconds()
	incidentFirst := nowMS - incidentWindow.Milliseconds()
	params := map[string]any{"target": id, "since": since, "span": span, "until": nowMS}
	source := healthSource(target)
	detail.Slots = make([]api.StatusSlot, detailSlots)
	for index := range detail.Slots {
		detail.Slots[index].From = since + int64(index)*span
	}
	memberIDs := make([]string, 0, 1+len(detail.Children))
	memberIDs = append(memberIDs, id)
	for _, child := range detail.Children {
		memberIDs = append(memberIDs, child.ID)
	}

	runCtx, cancel := context.WithCancel(ctx)
	defer cancel()
	var (
		wg       sync.WaitGroup
		errMu    sync.Mutex
		firstErr error
	)
	recordErr := func(e error) {
		if e == nil {
			return
		}
		errMu.Lock()
		if firstErr == nil {
			firstErr = e
			cancel()
		}
		errMu.Unlock()
	}

	var (
		latencyPoints []api.LatencyPoint
		latencyAvg    *float64
		latencyNow    *float64
		certExpiresAt int64
	)
	childRuns := make([][]downRun, len(detail.Children))
	hasAsync := len(target.Probes) > 0 || len(detail.Children) > 0
	var sem chan struct{}
	if hasAsync {
		sem = make(chan struct{}, 4)
		if len(target.Probes) > 0 {
			wg.Add(1)
			go func() {
				defer wg.Done()
				select {
				case sem <- struct{}{}:
					defer func() { <-sem }()
				case <-runCtx.Done():
					return
				}
				pts, avg, err := b.latencyHistory(runCtx, target, since, span)
				if err != nil {
					recordErr(err)
					return
				}
				latencyPoints, latencyAvg = pts, avg
				if !target.Paused {
					nowLat, certAt, err := b.latestProbeAndCert(runCtx, id, since)
					if err != nil {
						recordErr(err)
						return
					}
					latencyNow, certExpiresAt = nowLat, certAt
				}
			}()
		}
		for idx, child := range detail.Children {
			childTarget, ok := targets[child.ID]
			if !ok {
				continue
			}
			wg.Add(1)
			go func(pos int, ct config.Target, state string) {
				defer wg.Done()
				select {
				case sem <- struct{}{}:
					defer func() { <-sem }()
				case <-runCtx.Done():
					return
				}
				runs, err := b.downRunsForMember(runCtx, ct, state, incidentFirst, nowMS)
				if err != nil {
					recordErr(err)
					return
				}
				childRuns[pos] = runs
			}(idx, childTarget, child.State)
		}
	}

	var selfDownRuns []downRun
	var prefetchedAlerts []rules.Alert
	haveSelfDownRuns := false
	if visitor, ok := b.options.SQL.(targetSampleVisitor); ok {
		if target.Job == nil {
			runs, alerts, err := b.fillMonitorDetailStream(runCtx, visitor, &detail, target, source, memberIDs, now, since, span)
			if err != nil {
				recordErr(err)
			} else {
				selfDownRuns, prefetchedAlerts, haveSelfDownRuns = runs, alerts, true
			}
		} else {
			history, err := b.dayHistory(runCtx, target, now, false)
			if err != nil {
				recordErr(err)
			} else {
				detail.Days, detail.Uptime7d, detail.Uptime30d = history.days, history.uptime7d, history.uptime30d
				if history.notice != "" {
					detail.HistoryNotice = history.notice
				}
			}
		}
	} else {
		// Clamp before grouping so a sample exactly at now joins, rather than overwrites, the last bucket.
		slotIndex := `MIN(CAST((ts - :since) / :span AS INTEGER), ` + strconv.Itoa(detailSlots-1) + `)`
		normalized := confirmedHealthSource(target, since-(config.FailureConfirmation+healthGap(target)).Milliseconds(), nowMS)
		slotQuery := `SELECT ` + slotIndex + `, ` + stateWorstSQL + `, SUM(CASE WHEN state = 'up' THEN 1 ELSE 0 END), SUM(CASE WHEN state IN ('up', 'down') THEN 1 ELSE 0 END) FROM (` + normalized + `) WHERE ts >= :since GROUP BY 1`
		rows, err := b.options.SQL.Query(runCtx, bind(slotQuery, params))
		if err != nil {
			recordErr(err)
		} else {
			var up24, all24 float64
			for _, row := range rows.Rows {
				index, _ := row[0].(int64)
				worst, _ := row[1].(int64)
				up, _ := number(row[2])
				all, _ := number(row[3])
				index = min(index, detailSlots-1)
				if index < 0 {
					continue
				}
				detail.Slots[index].State, detail.Slots[index].Uptime = worstName[worst], percent(up, all)
				up24, all24 = up24+up, all24+all
			}
			detail.Uptime24h = percent(up24, all24)

			if history, err := b.dayHistory(runCtx, target, now, true); err != nil {
				recordErr(err)
			} else {
				detail.Days, detail.Uptime7d, detail.Uptime30d = history.days, history.uptime7d, history.uptime30d
				if history.notice != "" {
					detail.HistoryNotice = history.notice
				}
				if err := b.monitorEvents(runCtx, &detail, target, params); err != nil {
					recordErr(err)
				} else if err := b.monitorSegments(runCtx, &detail, target, source, history.first, nowMS); err != nil {
					recordErr(err)
				} else {
					attachSummaryHours(detail.Days, history.summary, nowMS)
				}
			}
		}
	}

	wg.Wait()
	if firstErr != nil {
		return api.MonitorDetail{}, firstErr
	}
	if len(target.Probes) > 0 {
		detail.Latency, detail.LatencyAvg = latencyPoints, latencyAvg
		if !target.Paused {
			detail.LatencyNow = latencyNow
			detail.CertExpiresAt = certExpiresAt
		}
	}

	if err := b.monitorIncidentsWithRuns(ctx, &detail, targets, selfDownRuns, haveSelfDownRuns, childRuns, true, prefetchedAlerts, haveSelfDownRuns); err != nil {
		return api.MonitorDetail{}, err
	}
	return detail, nil
}

// fillMonitorDetailStream computes 24h slots, 30d raw hours, state-change events, compacted timeline
// segments and self outage runs in a single covering-index pass over the target's raw samples.
func (b *APIBackend) fillMonitorDetailStream(ctx context.Context, visitor targetSampleVisitor, detail *api.MonitorDetail, target config.Target, source string, memberIDs []string, now time.Time, since, span int64) ([]downRun, []rules.Alert, error) {
	nowMS := now.UnixMilli()
	local := now.Local()
	today := time.Date(local.Year(), local.Month(), local.Day(), 0, 0, 0, 0, local.Location())
	firstDay := today.AddDate(0, 0, -(detailDays - 1))
	starts := make([]int64, detailDays+1)
	detail.Days = make([]api.StatusSlot, detailDays)
	for index := range detail.Days {
		starts[index] = firstDay.AddDate(0, 0, index).UnixMilli()
		detail.Days[index].From = starts[index]
	}
	starts[detailDays] = today.AddDate(0, 0, 1).UnixMilli()
	firstDayMS := starts[0]
	incidentFirst := nowMS - incidentWindow.Milliseconds()
	stale := healthGap(target).Milliseconds()
	confirm := config.FailureConfirmation.Milliseconds()
	lookback := min(firstDayMS, since) - confirm - stale

	names := map[string]string{}
	for _, host := range detail.Monitor.Hosts {
		names[host.CollectorID] = host.Hostname
	}
	texts := map[string]string{"up": "恢复正常", "down": "出现异常", "unknown": "状态未知"}

	var slotBeats [detailSlots]monitorBeat
	rawHours := map[int64]*monitorBeat{}
	var hasRaw bool
	var minRawTS int64
	var events []api.MonitorEvent
	var runs []monitorRun
	var rawDown []downRun

	type collectorState struct {
		hasRun         bool
		state          string
		first, last    int64
		firstShown     int64
		shown          bool
		firstIncident  int64
		hasIncident    bool
		firstSince     int64
		hasSince       bool
		confirmed      bool
		pendingTS      []int64
		prevEventState string
		seenEvent      bool
	}
	var currentCollector string
	var st collectorState

	recordConfirmed := func(ts int64, state string) {
		if ts >= since {
			idx := int(min((ts-since)/span, detailSlots-1))
			if idx >= 0 {
				slotBeats[idx].add(state, 1)
			}
		}
		if ts >= firstDayMS {
			hour := (ts / 3600000) * 3600000
			beat := rawHours[hour]
			if beat == nil {
				beat = &monitorBeat{}
				rawHours[hour] = beat
			}
			beat.add(state, 1)
		}
	}

	finishRun := func(nextTS int64) {
		if !st.hasRun {
			return
		}
		end := min(nextTS, st.last+stale)
		confirmedState := st.state
		if st.state == "down" && !st.confirmed {
			if end-st.first < confirm {
				confirmedState = "up"
			}
			for _, ts := range st.pendingTS {
				recordConfirmed(ts, confirmedState)
			}
			st.pendingTS = st.pendingTS[:0]
		}
		if st.hasSince {
			if !st.seenEvent {
				st.seenEvent = true
				st.prevEventState = confirmedState
			} else if st.prevEventState != confirmedState {
				events = append(events, api.MonitorEvent{TS: st.firstSince, Kind: confirmedState, Text: texts[confirmedState], Host: names[currentCollector]})
				st.prevEventState = confirmedState
			}
		}
		if st.shown {
			runs = append(runs, monitorRun{collector: currentCollector, from: st.firstShown, to: end, state: st.state})
		}
		if st.state == "down" && st.hasIncident {
			rawDown = append(rawDown, downRun{collector: currentCollector, start: st.firstIncident, end: end})
		}
		st.hasRun = false
	}

	err := visitor.VisitTargetSamples(ctx, source, target.ID, lookback, nowMS, func(collector string, at int64, state string) {
		if collector != currentCollector {
			finishRun(nowMS)
			currentCollector = collector
			st = collectorState{}
		}
		if !hasRaw || at < minRawTS {
			hasRaw, minRawTS = true, at
		}
		if !st.hasRun {
			st.hasRun, st.state, st.first, st.last = true, state, at, at
			st.shown, st.hasIncident, st.hasSince, st.confirmed = false, false, false, state != "down"
			st.pendingTS = st.pendingTS[:0]
		} else if state != st.state || at-st.last > stale {
			finishRun(at)
			st.hasRun, st.state, st.first, st.last = true, state, at, at
			st.shown, st.hasIncident, st.hasSince, st.confirmed = false, false, false, state != "down"
			st.pendingTS = st.pendingTS[:0]
		} else {
			st.last = at
		}
		if at >= firstDayMS && !st.shown {
			st.shown, st.firstShown = true, at
		}
		if at >= incidentFirst && !st.hasIncident {
			st.hasIncident, st.firstIncident = true, at
		}
		if at >= since && !st.hasSince {
			st.hasSince, st.firstSince = true, at
		}
		if st.state == "down" && !st.confirmed {
			if at-st.first >= confirm {
				st.confirmed = true
				for _, prev := range st.pendingTS {
					recordConfirmed(prev, "down")
				}
				st.pendingTS = st.pendingTS[:0]
				recordConfirmed(at, "down")
			} else if at >= since || at >= firstDayMS {
				st.pendingTS = append(st.pendingTS, at)
			}
		} else {
			recordConfirmed(at, st.state)
		}
	})
	if err != nil {
		return nil, nil, err
	}
	finishRun(nowMS)

	// Populate 24h slots and uptime.
	var up24, all24 float64
	for index, beat := range slotBeats {
		if !beat.observed {
			continue
		}
		detail.Slots[index].State = worstName[int64(beat.worst)]
		detail.Slots[index].Uptime = percent(float64(beat.up), float64(beat.all))
		up24, all24 = up24+float64(beat.up), all24+float64(beat.all)
	}
	detail.Uptime24h = percent(up24, all24)

	// Merge status_hour rollups before rawStart with streamed raw hours.
	rawStart := int64(9223372036854775807)
	if hasRaw {
		rawStart = (minRawTS / 3600000) * 3600000
	}
	dayUp, dayAll := make([]float64, detailDays), make([]float64, detailDays)
	dayWorst := make([]int64, detailDays)
	for index := range dayWorst {
		dayWorst[index] = -1
	}
	addHour := func(ts int64, up, all float64, worst int64) {
		index, found := slices.BinarySearch(starts, ts)
		if !found {
			index--
		}
		if index < 0 || index >= detailDays {
			return
		}
		dayUp[index], dayAll[index] = dayUp[index]+up, dayAll[index]+all
		if dayWorst[index] < 0 || worst < dayWorst[index] {
			dayWorst[index] = worst
		}
	}
	var summary []hourSummary
	if firstDayMS < rawStart {
		hourRange := store.MonitorSampleRangeSQL("status_hour", `target_id = :target AND ts >= :first AND ts < :rawStart`)
		hourQuery := `SELECT ts, CASE WHEN confirmation_ms<60000 AND worst=0 THEN 0 ELSE up END,
 CASE WHEN confirmation_ms<60000 AND worst=0 THEN 0 ELSE total END,
 CASE WHEN confirmation_ms<60000 AND worst=0 THEN 1 ELSE worst END,
 CASE WHEN confirmation_ms<60000 AND worst=0 THEN 1 ELSE 0 END
FROM (` + hourRange + `)`
		rows, err := b.options.SQL.Query(ctx, bind(hourQuery, map[string]any{"target": target.ID, "first": firstDayMS, "rawStart": rawStart}))
		if err != nil {
			return nil, nil, err
		}
		for _, row := range rows.Rows {
			ts, _ := row[0].(int64)
			if legacy, _ := row[4].(int64); legacy > 0 {
				detail.HistoryNotice = "部分旧汇总缺少持续时长，未计为异常；有原始采样的时段已按 1 分钟重算。"
			}
			up, _ := number(row[1])
			all, _ := number(row[2])
			worst, _ := row[3].(int64)
			addHour(ts, up, all, worst)
			if hasRaw {
				summary = append(summary, hourSummary{ts: ts, worst: worst, up: up, all: all})
			}
		}
	}
	for ts, beat := range rawHours {
		if beat.observed {
			addHour(ts, float64(beat.up), float64(beat.all), int64(beat.worst))
		}
	}
	var up7, all7, up30, all30 float64
	for index := range detail.Days {
		if dayWorst[index] >= 0 {
			detail.Days[index].State = worstName[dayWorst[index]]
		}
		detail.Days[index].Uptime = percent(dayUp[index], dayAll[index])
		up30, all30 = up30+dayUp[index], all30+dayAll[index]
		if index >= detailDays-7 {
			up7, all7 = up7+dayUp[index], all7+dayAll[index]
		}
	}
	detail.Uptime7d, detail.Uptime30d = percent(up7, all7), percent(up30, all30)

	// Attach alerts to 24h events (prefetching for self + children so incidents reuse the same query).
	alerts, err := b.alertHistoryForTargets(ctx, memberIDs, "all", now.Add(-detailDays*24*time.Hour).UnixMilli())
	if err != nil {
		return nil, nil, err
	}
	for _, alert := range alerts {
		if alert.TargetID != detail.Monitor.ID {
			continue
		}
		events = append(events, api.MonitorEvent{TS: alert.StartedAt, Kind: "alert", Text: cmp.Or(alert.Summary, "告警触发"), Host: names[alert.CollectorID]})
		if alert.ResolvedAt > 0 {
			events = append(events, api.MonitorEvent{TS: alert.ResolvedAt, Kind: "resolved", Text: "告警恢复", Host: names[alert.CollectorID]})
		}
	}
	slices.SortStableFunc(events, func(a, c api.MonitorEvent) int { return cmp.Compare(c.TS, a.TS) })
	detail.Events = append(detail.Events, events[:min(len(events), detailEvents)]...)

	// Attach compacted timeline segments.
	if len(runs) > store.QueryLimit {
		detail.HistoryNotice += "状态变化过多，精确时间仅展示最近读取的部分；未展示的时间不推断为正常。"
		slices.SortFunc(runs, func(a, c monitorRun) int {
			if order := cmp.Compare(c.from, a.from); order != 0 {
				return order
			}
			return cmp.Compare(a.collector, c.collector)
		})
		runs = runs[:store.QueryLimit]
	}
	attachMonitorRuns(detail, runs, nowMS)
	attachSummaryHours(detail.Days, summary, nowMS)

	// Sort qualifying outage runs newest-first and load only their opening reasons in a single batch when supported.
	slices.SortFunc(rawDown, func(a, c downRun) int { return cmp.Compare(c.start, a.start) })
	if len(rawDown) > incidentLimit {
		rawDown = rawDown[:incidentLimit]
	}
	qualifying := rawDown[:0]
	for _, run := range rawDown {
		ongoing := detail.Monitor.State == "down" && run.end >= nowMS-stale
		if !ongoing && run.end-run.start < confirm {
			continue
		}
		qualifying = append(qualifying, run)
	}
	reasons, err := batchTargetSampleReasons(ctx, visitor, source, target.ID, qualifying)
	if err != nil {
		return nil, nil, err
	}
	for i := range qualifying {
		qualifying[i].reason = reasons[i]
	}
	return qualifying, alerts, nil
}

// monitorSegments compacts consecutive samples in SQL before the read-only row limit applies.
// Missing observations never become a continuous healthy interval.
func (b *APIBackend) monitorSegments(ctx context.Context, detail *api.MonitorDetail, target config.Target, source string, first, now int64) error {
	stale := healthGap(target)
	rangeSQL := store.MonitorSampleRangeSQL(source, `target_id = :target AND ts >= :first AND ts <= :until`)
	observations := `SELECT collector_id, ts, state FROM (` + rangeSQL + `)`
	if source == "probe_results" {
		observations = `SELECT collector_id, ts, CASE MIN(ok) WHEN 1 THEN 'up' ELSE 'down' END AS state FROM (` + rangeSQL + `) GROUP BY collector_id, ts`
	}
	query := `WITH observations AS (` + observations + `),
ordered AS (SELECT *, LAG(state) OVER (PARTITION BY collector_id ORDER BY ts) AS previous,
 LAG(ts) OVER (PARTITION BY collector_id ORDER BY ts) AS previous_ts,
 LEAD(ts, 1, :until) OVER (PARTITION BY collector_id ORDER BY ts) AS next_ts FROM observations),
runs AS (SELECT *, SUM(CASE WHEN state = previous AND ts - previous_ts <= :stale THEN 0 ELSE 1 END)
 OVER (PARTITION BY collector_id ORDER BY ts) AS run FROM ordered)
SELECT collector_id, MIN(ts), MAX(MIN(next_ts, ts + :stale)), state
FROM runs GROUP BY collector_id, run, state ORDER BY 2 DESC`
	rows, err := b.options.SQL.Query(ctx, bind(query, map[string]any{"target": target.ID, "first": first, "until": now, "stale": stale.Milliseconds()}))
	if err != nil {
		return err
	}
	if rows.Truncated {
		detail.HistoryNotice += "状态变化过多，精确时间仅展示最近读取的部分；未展示的时间不推断为正常。"
	}
	runs := make([]monitorRun, 0, len(rows.Rows))
	for _, row := range rows.Rows {
		collector, _ := row[0].(string)
		from, _ := row[1].(int64)
		to, _ := row[2].(int64)
		state, _ := row[3].(string)
		runs = append(runs, monitorRun{collector: collector, from: from, to: to, state: state})
	}
	attachMonitorRuns(detail, runs, now)
	return nil
}

type monitorRun struct {
	collector, state string
	from, to         int64
}

func attachMonitorRuns(detail *api.MonitorDetail, runs []monitorRun, now int64) {
	type edge struct {
		ts        int64
		collector string
		state     string
		start     bool
	}
	var edges []edge
	var points []api.StatusSegment
	for _, run := range runs {
		collector, from, to, state := run.collector, run.from, run.to, run.state
		if state == "down" && to-from < config.FailureConfirmation.Milliseconds() {
			state = "up"
		}
		if from == to {
			if state == "down" {
				points = append(points, api.StatusSegment{From: from, To: to, State: state})
			}
			continue
		}
		edges = append(edges, edge{from, collector, state, true}, edge{to, collector, state, false})
	}
	slices.SortFunc(edges, func(a, c edge) int {
		if result := cmp.Compare(a.ts, c.ts); result != 0 {
			return result
		}
		if a.start != c.start {
			if a.start {
				return 1
			}
			return -1
		}
		return cmp.Compare(a.collector, c.collector)
	})
	active := map[string]string{}
	seen := map[string]bool{}
	var segments []api.StatusSegment
	var previous int64
	for index := 0; index < len(edges); {
		at := edges[index].ts
		state := ""
		for _, current := range active {
			if current == "down" {
				state = "down"
				break
			}
			if state == "" || current == "unknown" {
				state = current
			}
		}
		if state == "up" && len(active) < len(seen) {
			state = "unknown"
		}
		if state != "" && at > previous {
			if count := len(segments); count > 0 && segments[count-1].State == state && segments[count-1].To == previous {
				segments[count-1].To = at
			} else {
				segments = append(segments, api.StatusSegment{From: previous, To: at, State: state})
			}
		}
		for index < len(edges) && edges[index].ts == at {
			item := edges[index]
			if item.start {
				seen[item.collector] = true
				active[item.collector] = item.state
			} else {
				delete(active, item.collector)
			}
			index++
		}
		previous = at
	}
	// Keep disjoint intervals and zero-width points separate so both are monotone in both From and To,
	// allowing an O(slots + segments) two-pointer sweep instead of an O(slots * segments) nested scan.
	slices.SortFunc(points, func(a, c api.StatusSegment) int { return cmp.Compare(a.From, c.From) })
	attach := func(slots []api.StatusSlot, end int64) {
		i, p := 0, 0
		for index := range slots {
			slotFrom := slots[index].From
			to := end
			if index+1 < len(slots) {
				to = slots[index+1].From
			}
			last := index == len(slots)-1
			for i < len(segments) && segments[i].To <= slotFrom {
				i++
			}
			j := i
			for j < len(segments) {
				seg := segments[j]
				if seg.From >= to && !(last && seg.From == now && to == now) {
					break
				}
				clipped := seg
				clipped.From, clipped.To = max(seg.From, slotFrom), min(seg.To, to)
				slots[index].Segments = append(slots[index].Segments, clipped)
				if seg.To <= to && (last || to >= slotFrom) {
					i = j + 1
				}
				j++
			}
			for p < len(points) && points[p].To < slotFrom {
				p++
			}
			addedPoint := false
			for p < len(points) {
				pt := points[p]
				if pt.From >= to && !(last && pt.From == now && to == now) {
					break
				}
				slots[index].Segments = append(slots[index].Segments, pt)
				addedPoint = true
				p++
			}
			if addedPoint && len(slots[index].Segments) > 1 {
				slices.SortStableFunc(slots[index].Segments, func(a, c api.StatusSegment) int { return cmp.Compare(a.From, c.From) })
			}
		}
	}
	attach(detail.Slots, now)
	attach(detail.Days, now)
}

// monitorEvents turns raw states into the moments that changed, plus alerts, newest first.
func (b *APIBackend) monitorEvents(ctx context.Context, detail *api.MonitorDetail, target config.Target, params map[string]any) error {
	names := map[string]string{}
	for _, host := range detail.Monitor.Hosts {
		names[host.CollectorID] = host.Hostname
	}
	since := params["since"].(int64)
	normalized := confirmedHealthSource(target, since-(config.FailureConfirmation+healthGap(target)).Milliseconds(), b.options.Now().UnixMilli())
	query := `SELECT collector_id, ts, state FROM (` + normalized + `) WHERE ts >= :since ORDER BY collector_id, ts`
	rows, err := b.options.SQL.Query(ctx, bind(query, params))
	if err != nil {
		return err
	}
	texts := map[string]string{"up": "恢复正常", "down": "出现异常", "unknown": "状态未知"}
	previous := map[string]string{}
	var events []api.MonitorEvent
	for _, row := range rows.Rows {
		collectorID, _ := row[0].(string)
		ts, _ := row[1].(int64)
		state, _ := row[2].(string)
		last, seen := previous[collectorID]
		previous[collectorID] = state
		if !seen || last == state {
			continue
		}
		events = append(events, api.MonitorEvent{TS: ts, Kind: state, Text: texts[state], Host: names[collectorID]})
	}
	alerts, err := b.alertHistoryForTargets(ctx, []string{detail.Monitor.ID}, "all", b.options.Now().Add(-detailDays*24*time.Hour).UnixMilli())
	if err != nil {
		return err
	}
	for _, alert := range alerts {
		if alert.TargetID != detail.Monitor.ID {
			continue
		}
		events = append(events, api.MonitorEvent{TS: alert.StartedAt, Kind: "alert", Text: cmp.Or(alert.Summary, "告警触发"), Host: names[alert.CollectorID]})
		if alert.ResolvedAt > 0 {
			events = append(events, api.MonitorEvent{TS: alert.ResolvedAt, Kind: "resolved", Text: "告警恢复", Host: names[alert.CollectorID]})
		}
	}
	slices.SortStableFunc(events, func(a, c api.MonitorEvent) int { return cmp.Compare(c.TS, a.TS) })
	detail.Events = append(detail.Events, events[:min(len(events), detailEvents)]...)
	return nil
}

const (
	incidentWindow = 7 * 24 * time.Hour
	incidentLimit  = 200
)

// monitorIncidents lists outages of this service and everything below it, newest first. A recovered outage
// counts once it lasted the confirmation minute; one still going counts at once, like the live badge.
func (b *APIBackend) monitorIncidents(ctx context.Context, detail *api.MonitorDetail, targets map[string]config.Target) error {
	return b.monitorIncidentsWithSelf(ctx, detail, targets, nil, false, nil)
}

func (b *APIBackend) monitorIncidentsWithSelf(ctx context.Context, detail *api.MonitorDetail, targets map[string]config.Target, selfRuns []downRun, haveSelf bool, prefetchedAlerts []rules.Alert) error {
	return b.monitorIncidentsWithRuns(ctx, detail, targets, selfRuns, haveSelf, nil, false, prefetchedAlerts, prefetchedAlerts != nil)
}

func (b *APIBackend) monitorIncidentsWithRuns(ctx context.Context, detail *api.MonitorDetail, targets map[string]config.Target, selfRuns []downRun, haveSelf bool, childRuns [][]downRun, haveChildren bool, prefetchedAlerts []rules.Alert, havePrefetchedAlerts bool) error {
	now := b.options.Now().UnixMilli()
	first := now - incidentWindow.Milliseconds()
	members := append([]api.Monitor{detail.Monitor}, detail.Children...)
	var alerts []rules.Alert
	if havePrefetchedAlerts {
		// Reuse the 30-day alerts already read by fillMonitorDetailStream (strict superset of 7d incidentWindow).
		alerts = make([]rules.Alert, 0, len(prefetchedAlerts))
		for _, alert := range prefetchedAlerts {
			if alert.StartedAt >= first {
				alerts = append(alerts, alert)
			}
		}
	} else {
		memberIDs := make([]string, len(members))
		for i, member := range members {
			memberIDs[i] = member.ID
		}
		var err error
		alerts, err = b.alertHistoryForTargets(ctx, memberIDs, "all", first)
		if err != nil {
			return err
		}
	}
	alertsByTarget := make(map[string][]rules.Alert, len(members))
	for _, alert := range alerts {
		alertsByTarget[alert.TargetID] = append(alertsByTarget[alert.TargetID], alert)
	}
	incidents := []api.MonitorIncident{}
	for memberIdx, member := range members {
		target, ok := targets[member.ID]
		if !ok {
			continue
		}
		hosts := map[string]string{}
		for _, host := range member.Hosts {
			hosts[host.CollectorID] = cmp.Or(host.Hostname, host.CollectorID)
		}
		depth := 0
		if member.ID != detail.Monitor.ID {
			depth = member.Depth
		}
		var runs []downRun
		var err error
		if member.ID == detail.Monitor.ID && haveSelf {
			runs = selfRuns
		} else if memberIdx > 0 && haveChildren && memberIdx-1 < len(childRuns) {
			runs = childRuns[memberIdx-1]
		} else {
			runs, err = b.downRunsForMember(ctx, target, member.State, first, now)
			if err != nil {
				return err
			}
		}
		memberAlerts := alertsByTarget[member.ID]
		used := make([]bool, len(memberAlerts))
		for _, run := range runs {
			ongoing := member.State == "down" && run.end >= now-healthGap(target).Milliseconds()
			if !ongoing && run.end-run.start < config.FailureConfirmation.Milliseconds() {
				continue
			}
			item := api.MonitorIncident{MonitorID: member.ID, MonitorName: member.Name, Depth: depth, Kind: "down", From: run.start, To: run.end, Reason: run.reason, Host: hosts[run.collector], Alerts: []api.IncidentAlert{}}
			if ongoing {
				item.To = 0
			}
			item.DurationMS = cmp.Or(item.To, now) - item.From
			for index, alert := range memberAlerts {
				if alert.StartedAt >= item.From-config.FailureConfirmation.Milliseconds() && alert.StartedAt <= cmp.Or(item.To, now) {
					item.Alerts = append(item.Alerts, api.IncidentAlert{StartedAt: alert.StartedAt, ResolvedAt: alert.ResolvedAt, Severity: alert.Severity, Summary: cmp.Or(alert.Summary, "告警触发")})
					used[index] = true
				}
			}
			incidents = append(incidents, item)
		}
		// Alerts with no outage around them (a certificate about to expire, say) still belong in the history.
		for index, alert := range memberAlerts {
			if used[index] || alert.StartedAt < first {
				continue
			}
			end := alert.ResolvedAt
			incidents = append(incidents, api.MonitorIncident{MonitorID: member.ID, MonitorName: member.Name, Depth: depth, Kind: "alert", From: alert.StartedAt, To: end, DurationMS: cmp.Or(end, now) - alert.StartedAt, Reason: cmp.Or(alert.Summary, "告警触发"), Host: hosts[alert.CollectorID], Alerts: []api.IncidentAlert{{StartedAt: alert.StartedAt, ResolvedAt: alert.ResolvedAt, Severity: alert.Severity, Summary: cmp.Or(alert.Summary, "告警触发")}}})
		}
	}
	slices.SortStableFunc(incidents, func(a, c api.MonitorIncident) int { return cmp.Compare(c.From, a.From) })
	detail.Incidents = incidents[:min(len(incidents), incidentLimit)]
	return nil
}

type downRun struct {
	collector, reason string
	start, end        int64
}

// downRunsForMember streams the target's covering index to locate down runs and only looks up
// opening reasons for outages that will actually be reported.
func (b *APIBackend) downRunsForMember(ctx context.Context, target config.Target, memberState string, first, now int64) ([]downRun, error) {
	visitor, ok := b.options.SQL.(targetSampleVisitor)
	if !ok {
		return b.downRuns(ctx, target, first, now)
	}
	source := healthSource(target)
	stale := healthGap(target).Milliseconds()
	confirm := config.FailureConfirmation.Milliseconds()
	var runs []downRun
	var currentCollector, curState string
	var hasRun bool
	var runStart, runLast int64
	finish := func(nextTS int64) {
		if !hasRun {
			return
		}
		if curState == "down" {
			runs = append(runs, downRun{collector: currentCollector, start: runStart, end: min(nextTS, runLast+stale)})
		}
		hasRun = false
	}
	if err := visitor.VisitTargetSamples(ctx, source, target.ID, first, now, func(collector string, at int64, state string) {
		if collector != currentCollector {
			finish(now)
			currentCollector = collector
		}
		if !hasRun {
			hasRun, curState, runStart, runLast = true, state, at, at
			return
		}
		if state != curState || at-runLast > stale {
			finish(at)
			hasRun, curState, runStart, runLast = true, state, at, at
			return
		}
		runLast = at
	}); err != nil {
		return nil, err
	}
	finish(now)
	slices.SortFunc(runs, func(a, c downRun) int { return cmp.Compare(c.start, a.start) })
	if len(runs) > incidentLimit {
		runs = runs[:incidentLimit]
	}
	qualifying := runs[:0]
	for _, run := range runs {
		ongoing := memberState == "down" && run.end >= now-stale
		if !ongoing && run.end-run.start < confirm {
			continue
		}
		qualifying = append(qualifying, run)
	}
	reasons, err := batchTargetSampleReasons(ctx, visitor, source, target.ID, qualifying)
	if err != nil {
		return nil, err
	}
	for i := range qualifying {
		qualifying[i].reason = reasons[i]
	}
	return qualifying, nil
}

// downRuns groups raw samples into runs per computer, like the timeline, and keeps the failing ones with the
// reason recorded when each began.
func (b *APIBackend) downRuns(ctx context.Context, target config.Target, first, now int64) ([]downRun, error) {
	source := healthSource(target)
	rangeSQL := store.MonitorSampleRangeSQL(source, `target_id = :target AND ts >= :first AND ts <= :until`)
	observations := `SELECT collector_id, ts, state, json_extract(detail, '$.reason') AS reason FROM (` + rangeSQL + `)`
	if source == "probe_results" {
		observations = `SELECT collector_id, ts, CASE MIN(ok) WHEN 1 THEN 'up' ELSE 'down' END AS state, MAX(COALESCE(error, '')) AS reason FROM (` + rangeSQL + `) GROUP BY collector_id, ts`
	}
	query := `WITH observations AS (` + observations + `),
ordered AS (SELECT *, LAG(state) OVER (PARTITION BY collector_id ORDER BY ts) AS previous,
 LAG(ts) OVER (PARTITION BY collector_id ORDER BY ts) AS previous_ts,
 LEAD(ts, 1, :until) OVER (PARTITION BY collector_id ORDER BY ts) AS next_ts FROM observations),
runs AS (SELECT *, SUM(CASE WHEN state = previous AND ts - previous_ts <= :stale THEN 0 ELSE 1 END)
 OVER (PARTITION BY collector_id ORDER BY ts) AS run FROM ordered),
opened AS (SELECT *, FIRST_VALUE(reason) OVER (PARTITION BY collector_id, run ORDER BY ts) AS opening FROM runs WHERE state = 'down')
SELECT collector_id, MIN(ts), MAX(MIN(next_ts, ts + :stale)), MAX(COALESCE(opening, ''))
FROM opened GROUP BY collector_id, run ORDER BY 2 DESC LIMIT ` + strconv.Itoa(incidentLimit)
	rows, err := b.options.SQL.Query(ctx, bind(query, map[string]any{"target": target.ID, "first": first, "until": now, "stale": healthGap(target).Milliseconds()}))
	if err != nil {
		return nil, err
	}
	runs := make([]downRun, 0, len(rows.Rows))
	for _, row := range rows.Rows {
		var run downRun
		run.collector, _ = row[0].(string)
		start, _ := number(row[1])
		end, _ := number(row[2])
		run.start, run.end = int64(start), int64(end)
		run.reason, _ = row[3].(string)
		runs = append(runs, run)
	}
	return runs, nil
}

type dayHistory struct {
	days                []api.StatusSlot
	uptime7d, uptime30d *float64
	first               int64
	notice              string
	summary             []hourSummary
}

// hourSummary is one status_hour row read for a time whose raw samples are gone.
type hourSummary struct {
	ts, worst int64
	up, all   float64
}

// attachSummaryHours gives a day that is partly raw its summary-only hours too, so the day is not drawn empty
// where the raw samples have expired. Those ranges are whole hours with the hour's share and never claim when
// inside the hour a failure happened; days that are summary only keep their plain daily share.
func attachSummaryHours(days []api.StatusSlot, hours []hourSummary, end int64) {
	if len(hours) == 0 {
		return
	}
	slices.SortFunc(hours, func(a, c hourSummary) int { return cmp.Compare(a.ts, c.ts) })
	// Several computers watching one service each keep their own row for the hour.
	merged := hours[:0]
	for _, hour := range hours {
		if count := len(merged); count > 0 && merged[count-1].ts == hour.ts {
			last := &merged[count-1]
			last.up, last.all, last.worst = last.up+hour.up, last.all+hour.all, min(last.worst, hour.worst)
			continue
		}
		merged = append(merged, hour)
	}
	hourMS := time.Hour.Milliseconds()
	for index := range days {
		if len(days[index].Segments) == 0 {
			continue
		}
		to := end
		if index+1 < len(days) {
			to = days[index+1].From
		}
		var added []api.StatusSegment
		var addedUp, addedAll float64
		for _, hour := range merged {
			from, end := max(hour.ts, days[index].From), min(hour.ts+hourMS, to)
			if from >= end {
				continue
			}
			state, clean := worstName[hour.worst], hour.up == hour.all
			// Clean hours in a row join up; an hour with a failure keeps its own hour so its place stays visible.
			if count := len(added); count > 0 && clean && added[count-1].To == hour.ts && added[count-1].State == state && addedUp == addedAll {
				addedUp, addedAll = addedUp+hour.up, addedAll+hour.all
				added[count-1].To, added[count-1].Uptime = end, percent(addedUp, addedAll)
				continue
			}
			addedUp, addedAll = hour.up, hour.all
			added = append(added, api.StatusSegment{From: from, To: end, State: state, Summary: true, Uptime: percent(hour.up, hour.all)})
		}
		if len(added) > 0 {
			days[index].Segments = append(added, days[index].Segments...)
			slices.SortStableFunc(days[index].Segments, func(a, c api.StatusSegment) int { return cmp.Compare(a.From, c.From) })
		}
	}
}

// dayHistory is the 30-day bar and its 7/30-day availability, shared by the detail page and the cards that show them.
func (b *APIBackend) dayHistory(ctx context.Context, target config.Target, now time.Time, includeSummaryHours bool) (dayHistory, error) {
	var result dayHistory
	// Days start at local midnight, the way people read "today" and "yesterday".
	local := now.Local()
	today := time.Date(local.Year(), local.Month(), local.Day(), 0, 0, 0, 0, local.Location())
	first := today.AddDate(0, 0, -(detailDays - 1))
	result.days = make([]api.StatusSlot, detailDays)
	starts := make([]int64, detailDays+1)
	for index := range result.days {
		starts[index] = first.AddDate(0, 0, index).UnixMilli()
		result.days[index].From = starts[index]
	}
	starts[detailDays] = today.AddDate(0, 0, 1).UnixMilli()
	dayUp, dayAll := make([]float64, detailDays), make([]float64, detailDays)
	dayWorst := make([]int64, detailDays)
	for index := range dayWorst {
		dayWorst[index] = -1
	}
	addHour := func(ts int64, up, all float64, worst int64) {
		index, found := slices.BinarySearch(starts, ts)
		if !found {
			index--
		}
		if index < 0 || index >= detailDays {
			return
		}
		dayUp[index], dayAll[index] = dayUp[index]+up, dayAll[index]+all
		if dayWorst[index] < 0 || worst < dayWorst[index] {
			dayWorst[index] = worst
		}
	}
	if visitor, ok := b.options.SQL.(targetSampleVisitor); ok && target.Job == nil {
		nowMS := now.UnixMilli()
		stale := healthGap(target).Milliseconds()
		confirm := config.FailureConfirmation.Milliseconds()
		lookback := starts[0] - confirm - stale
		rawHours := map[int64]*monitorBeat{}
		var hasRaw bool
		var minRawTS int64
		var currentCollector, curState string
		var hasRun, confirmed bool
		var runFirst, runLast int64
		var pendingTS []int64
		record := func(ts int64, state string) {
			if ts < starts[0] {
				return
			}
			hour := (ts / 3600000) * 3600000
			beat := rawHours[hour]
			if beat == nil {
				beat = &monitorBeat{}
				rawHours[hour] = beat
			}
			beat.add(state, 1)
		}
		finish := func(nextTS int64) {
			if !hasRun {
				return
			}
			if curState == "down" && !confirmed {
				state := "down"
				if min(nextTS, runLast+stale)-runFirst < confirm {
					state = "up"
				}
				for _, ts := range pendingTS {
					record(ts, state)
				}
				pendingTS = pendingTS[:0]
			}
			hasRun = false
		}
		if err := visitor.VisitTargetSamples(ctx, healthSource(target), target.ID, lookback, nowMS, func(collector string, at int64, state string) {
			if collector != currentCollector {
				finish(nowMS)
				currentCollector = collector
			}
			if !hasRaw || at < minRawTS {
				hasRaw, minRawTS = true, at
			}
			if !hasRun || state != curState || at-runLast > stale {
				if hasRun {
					finish(at)
				}
				hasRun, curState, runFirst, runLast, confirmed = true, state, at, at, state != "down"
				pendingTS = pendingTS[:0]
			} else {
				runLast = at
			}
			if curState == "down" && !confirmed {
				if at-runFirst >= confirm {
					confirmed = true
					for _, ts := range pendingTS {
						record(ts, "down")
					}
					pendingTS = pendingTS[:0]
					record(at, "down")
				} else if at >= starts[0] {
					pendingTS = append(pendingTS, at)
				}
			} else {
				record(at, curState)
			}
		}); err != nil {
			return result, err
		}
		finish(nowMS)
		rawStart := int64(9223372036854775807)
		if hasRaw {
			rawStart = (minRawTS / 3600000) * 3600000
		}
		if starts[0] < rawStart {
			hourRange := store.MonitorSampleRangeSQL("status_hour", `target_id = :target AND ts >= :first AND ts < :rawStart`)
			hourQuery := `SELECT ts, CASE WHEN confirmation_ms<60000 AND worst=0 THEN 0 ELSE up END,
 CASE WHEN confirmation_ms<60000 AND worst=0 THEN 0 ELSE total END,
 CASE WHEN confirmation_ms<60000 AND worst=0 THEN 1 ELSE worst END,
 CASE WHEN confirmation_ms<60000 AND worst=0 THEN 1 ELSE 0 END
FROM (` + hourRange + `)`
			rows, err := b.options.SQL.Query(ctx, bind(hourQuery, map[string]any{"target": target.ID, "first": starts[0], "rawStart": rawStart}))
			if err != nil {
				return result, err
			}
			for _, row := range rows.Rows {
				ts, _ := row[0].(int64)
				if legacy, _ := row[4].(int64); legacy > 0 {
					result.notice = "部分旧汇总缺少持续时长，未计为异常；有原始采样的时段已按 1 分钟重算。"
				}
				up, _ := number(row[1])
				all, _ := number(row[2])
				worst, _ := row[3].(int64)
				addHour(ts, up, all, worst)
			}
		}
		for ts, beat := range rawHours {
			if beat.observed {
				addHour(ts, float64(beat.up), float64(beat.all), int64(beat.worst))
			}
		}
	} else {
		normalizedDays := confirmedHealthSource(target, starts[0]-(config.FailureConfirmation+healthGap(target)).Milliseconds(), now.UnixMilli())
		dayQuery := `WITH confirmed_raw AS (` + normalizedDays + `), raw_start AS (SELECT MIN(ts)/3600000*3600000 AS first FROM confirmed_raw)
SELECT ts, CASE WHEN confirmation_ms<60000 AND worst=0 THEN 0 ELSE up END,
 CASE WHEN confirmation_ms<60000 AND worst=0 THEN 0 ELSE total END,
 CASE WHEN confirmation_ms<60000 AND worst=0 THEN 1 ELSE worst END,
 CASE WHEN confirmation_ms<60000 AND worst=0 THEN 1 ELSE 0 END, 1
FROM (` + store.MonitorSampleRangeSQL("status_hour", `target_id = :target AND ts >= :first`) + `) WHERE ts<COALESCE((SELECT first FROM raw_start),9223372036854775807)
UNION ALL SELECT ts/3600000*3600000, SUM(CASE WHEN state='up' THEN 1 ELSE 0 END), SUM(CASE WHEN state IN ('up','down') THEN 1 ELSE 0 END), ` + stateWorstSQL + `,0,0 FROM confirmed_raw WHERE ts>=:first GROUP BY 1`
		rows, err := b.options.SQL.Query(ctx, bind(dayQuery, map[string]any{"target": target.ID, "first": starts[0]}))
		if err != nil {
			return result, err
		}
		for _, row := range rows.Rows {
			ts, _ := row[0].(int64)
			if legacy, _ := row[4].(int64); legacy > 0 {
				result.notice = "部分旧汇总缺少持续时长，未计为异常；有原始采样的时段已按 1 分钟重算。"
			}
			up, _ := number(row[1])
			all, _ := number(row[2])
			worst, _ := row[3].(int64)
			addHour(ts, up, all, worst)
			if summary, _ := row[5].(int64); includeSummaryHours && summary > 0 {
				result.summary = append(result.summary, hourSummary{ts: ts, worst: worst, up: up, all: all})
			}
		}
	}
	var up7, all7, up30, all30 float64
	for index := range result.days {
		if dayWorst[index] >= 0 {
			result.days[index].State = worstName[dayWorst[index]]
		}
		result.days[index].Uptime = percent(dayUp[index], dayAll[index])
		up30, all30 = up30+dayUp[index], all30+dayAll[index]
		if index >= detailDays-7 {
			up7, all7 = up7+dayUp[index], all7+dayAll[index]
		}
	}
	result.uptime7d, result.uptime30d, result.first = percent(up7, all7), percent(up30, all30), starts[0]
	return result, nil
}

// latencyHistory averages successful probes per 15-minute slot over the last day.
func (b *APIBackend) latencyHistory(ctx context.Context, target config.Target, since, span int64) ([]api.LatencyPoint, *float64, error) {
	points := []api.LatencyPoint{}
	probeRange := store.MonitorSampleRangeSQL("probe_results", `target_id = :target AND ok = 1 AND ts >= :since`)
	rows, err := b.options.SQL.Query(ctx, bind(`SELECT CAST((ts - :since) / :span AS INTEGER), AVG(latency_ms), COUNT(*) FROM (`+probeRange+`) GROUP BY 1 ORDER BY 1`, map[string]any{"target": target.ID, "since": since, "span": span}))
	if err != nil {
		return points, nil, err
	}
	var sum, count float64
	for _, row := range rows.Rows {
		index, _ := row[0].(int64)
		average, _ := number(row[1])
		samples, _ := number(row[2])
		if index = min(index, detailSlots-1); index >= 0 {
			points = append(points, api.LatencyPoint{TS: since + index*span + span/2, MS: average})
			sum, count = sum+average*samples, count+samples
		}
	}
	if count == 0 {
		return points, nil, nil
	}
	average := sum / count
	return points, &average, nil
}
