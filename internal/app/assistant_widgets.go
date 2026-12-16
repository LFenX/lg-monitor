// Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor

package app

import (
	"encoding/json"
	"fmt"
	"math"
	"slices"
	"strings"
)

// assistantWidget is a rich, interactive lgmon-native UI card streamed to Bohemia's conversation timeline.
type assistantWidget struct {
	ID       string `json:"id"`
	Kind     string `json:"kind"`             // services | processes | alerts | devices | query | receipt
	Source   string `json:"source,omitempty"` // "auto" (collapsible lookup summary) | "explicit" (rendered via render_ui_widget)
	DeviceID string `json:"deviceId,omitempty"`
	Title    string `json:"title"`
	Subtitle string `json:"subtitle,omitempty"`
	Data     any    `json:"data"`
}

// buildAutoWidget inspects structured lgmon tool outputs and turns high-signal results into interactive UI widgets.
func buildAutoWidget(callID, toolName string, input map[string]any, rawOutput string, lang ...string) *assistantWidget {
	raw := strings.TrimSpace(rawOutput)
	if raw == "" || (raw[0] != '{' && raw[0] != '[') {
		return nil
	}
	en := len(lang) > 0 && lang[0] == "en"
	var w *assistantWidget
	switch toolName {
	case "list_monitors":
		title := "服务实时状态"
		if en {
			title = "Live Service Status"
		}
		w = buildMonitorsWidget(callID, title, raw, en)
	case "get_board":
		w = buildBoardWidget(callID, raw, en)
	case "get_monitor":
		w = buildSingleMonitorWidget(callID, raw, en)
	case "explore":
		w = buildExploreWidget(callID, input, raw, en)
	case "list_processes":
		w = buildProcessListWidget(callID, raw, en)
	case "list_alerts":
		w = buildAlertsWidget(callID, raw, en)
	case "get_alert_diagnostics":
		w = buildAlertDiagWidget(callID, raw, en)
	case "list_devices":
		w = buildDevicesWidget(callID, raw, en)
	case "query_sql":
		w = buildQueryWidget(callID, input, raw, en)
	case "get_target_history":
		w = buildTargetHistoryWidget(callID, input, raw, en)
	case "get_storage":
		w = buildStorageWidget(callID, raw, en)
	case "list_job_days", "get_job_day":
		w = buildJobWidget(callID, toolName, raw, en)
	case "add_monitor", "edit_monitor", "remove_monitor", "create_board", "update_board", "delete_board",
		"put_monitor_doc", "ack_alert", "silence", "delete_silence", "create_dashboard", "put_dashboard",
		"delete_dashboard", "put_device_alerts", "restart_service", "feishu_save_chat":
		w = buildReceiptWidget(callID, toolName, input, raw, en)
	}
	if w != nil && w.Source == "" {
		w.Source = "auto"
	}
	return w
}

func buildMonitorsWidget(callID, title, raw string, en bool) *assistantWidget {
	var items []map[string]any
	if json.Unmarshal([]byte(raw), &items) != nil || len(items) == 0 {
		return nil
	}
	rows, up, down, unknown := extractServiceRows(items)
	if len(rows) == 0 {
		return nil
	}
	return &assistantWidget{
		ID:       "w-" + callID,
		Kind:     "services",
		Title:    title,
		Subtitle: formatServiceSummary(len(rows), up, down, unknown, en),
		Data: map[string]any{
			"summary": map[string]int{"total": len(rows), "up": up, "down": down, "unknown": unknown},
			"items":   rows[:min(len(rows), 24)],
			"more":    max(0, len(rows)-24),
		},
	}
}

func formatServiceSummary(total, up, down, unknown int, en bool) string {
	if en {
		if down == 0 && unknown == 0 {
			return fmt.Sprintf("%d services · all healthy", total)
		}
		parts := []string{fmt.Sprintf("%d services", total)}
		if up > 0 {
			parts = append(parts, fmt.Sprintf("%d up", up))
		}
		if down > 0 {
			parts = append(parts, fmt.Sprintf("%d down", down))
		}
		if unknown > 0 {
			parts = append(parts, fmt.Sprintf("%d pending", unknown))
		}
		return strings.Join(parts, " · ")
	}
	if down == 0 && unknown == 0 {
		return fmt.Sprintf("共 %d 项 · 全部正常", total)
	}
	parts := []string{fmt.Sprintf("共 %d 项", total)}
	if up > 0 {
		parts = append(parts, fmt.Sprintf("正常 %d", up))
	}
	if down > 0 {
		parts = append(parts, fmt.Sprintf("异常 %d", down))
	}
	if unknown > 0 {
		parts = append(parts, fmt.Sprintf("等待 %d", unknown))
	}
	return strings.Join(parts, " · ")
}

func buildBoardWidget(callID, raw string, en bool) *assistantWidget {
	var board struct {
		ID      string           `json:"id"`
		Name    string           `json:"name"`
		Items   []map[string]any `json:"items"`
		Summary struct {
			Services int      `json:"services"`
			Children int      `json:"children"`
			Up       int      `json:"up"`
			Down     int      `json:"down"`
			Unknown  int      `json:"unknown"`
			Uptime   *float64 `json:"uptime"`
		} `json:"summary"`
	}
	if json.Unmarshal([]byte(raw), &board) != nil || len(board.Items) == 0 {
		return nil
	}
	rows, up, down, unknown := extractServiceRows(board.Items)
	sub := formatServiceSummary(len(rows), up, down, unknown, en)
	if board.Summary.Uptime != nil {
		if en {
			sub += fmt.Sprintf(" · 24h %.1f%%", *board.Summary.Uptime)
		} else {
			sub += fmt.Sprintf(" · 24h 可用率 %.1f%%", *board.Summary.Uptime)
		}
	}
	prefix := "面板 · "
	if en {
		prefix = "Board · "
	}
	return &assistantWidget{
		ID:       "w-" + callID,
		Kind:     "services",
		Title:    prefix + firstOf(board.Name, board.ID),
		Subtitle: sub,
		Data: map[string]any{
			"boardId": board.ID,
			"summary": map[string]int{"total": len(rows), "up": up, "down": down, "unknown": unknown},
			"items":   rows[:min(len(rows), 24)],
			"more":    max(0, len(rows)-24),
		},
	}
}

func buildSingleMonitorWidget(callID, raw string, en bool) *assistantWidget {
	var detail struct {
		Monitor    map[string]any `json:"monitor"`
		Uptime24h  *float64       `json:"uptime24h"`
		Uptime7d   *float64       `json:"uptime7d"`
		LatencyNow *float64       `json:"latencyNow"`
		LatencyAvg *float64       `json:"latencyAvg"`
		Children   []map[string]any
	}
	if json.Unmarshal([]byte(raw), &detail) != nil || len(detail.Monitor) == 0 {
		return nil
	}
	all := append([]map[string]any{detail.Monitor}, detail.Children...)
	rows, up, down, unknown := extractServiceRows(all)
	if len(rows) == 0 {
		return nil
	}
	if detail.Uptime24h != nil {
		rows[0]["uptime"] = *detail.Uptime24h
	}
	if detail.LatencyNow != nil {
		rows[0]["latencyMs"] = *detail.LatencyNow
	}
	name, _ := detail.Monitor["name"].(string)
	sub := ""
	if detail.Uptime24h != nil {
		sub = fmt.Sprintf("24h %.1f%%", *detail.Uptime24h)
	}
	if detail.Uptime7d != nil {
		if sub != "" {
			sub += " · "
		}
		sub += fmt.Sprintf("7d %.1f%%", *detail.Uptime7d)
	}
	if detail.LatencyAvg != nil {
		if sub != "" {
			sub += " · "
		}
		if en {
			sub += fmt.Sprintf("avg %.0fms", *detail.LatencyAvg)
		} else {
			sub += fmt.Sprintf("平均 %.0fms", *detail.LatencyAvg)
		}
	}
	prefix := "服务详情 · "
	if en {
		prefix = "Service · "
	}
	return &assistantWidget{
		ID:       "w-" + callID,
		Kind:     "services",
		Title:    prefix + firstOf(name, fmt.Sprint(detail.Monitor["id"])),
		Subtitle: sub,
		Data: map[string]any{
			"summary": map[string]int{"total": len(rows), "up": up, "down": down, "unknown": unknown},
			"items":   rows[:min(len(rows), 12)],
		},
	}
}

func extractServiceRows(items []map[string]any) ([]map[string]any, int, int, int) {
	rows := make([]map[string]any, 0, len(items))
	up, down, unknown := 0, 0, 0
	for _, m := range items {
		id, _ := m["id"].(string)
		name, _ := m["name"].(string)
		if id == "" && name == "" {
			continue
		}
		state, _ := m["overall"].(string)
		if state == "" {
			state, _ = m["state"].(string)
		}
		switch state {
		case "up":
			up++
		case "down":
			down++
		default:
			state = "unknown"
			unknown++
		}
		row := map[string]any{
			"id":     id,
			"name":   firstOf(name, id),
			"state":  state,
			"role":   m["role"],
			"kind":   m["kind"],
			"parent": m["parent"],
			"issue":  m["issue"],
			"entry":  m["entry"],
			"href":   "#/monitors/" + id,
		}
		if u, ok := m["uptime"].(float64); ok {
			row["uptime"] = math.Round(u*10) / 10
		}
		if l, ok := m["latencyMs"].(float64); ok {
			row["latencyMs"] = math.Round(l)
		}
		if beats, ok := m["beats"].([]any); ok && len(beats) > 0 {
			slice := beats
			if len(slice) > 24 {
				slice = slice[len(slice)-24:]
			}
			row["beats"] = slice
		}
		rows = append(rows, row)
	}
	// Put down services first so issues immediately surface at the top.
	slices.SortStableFunc(rows, func(a, b map[string]any) int {
		rank := func(s any) int {
			switch s {
			case "down":
				return 0
			case "unknown":
				return 1
			default:
				return 2
			}
		}
		return rank(a["state"]) - rank(b["state"])
	})
	return rows, up, down, unknown
}

func buildExploreWidget(callID string, input map[string]any, raw string, en bool) *assistantWidget {
	var res struct {
		Kind      string `json:"kind"`
		Total     int    `json:"total"`
		Matched   int    `json:"matched"`
		Collector struct {
			Hostname string `json:"hostname"`
		} `json:"collector"`
		Items []struct {
			Kind        string  `json:"kind"`
			Name        string  `json:"name"`
			DisplayName string  `json:"displayName"`
			State       string  `json:"state"`
			StartType   string  `json:"startType"`
			Result      string  `json:"result"`
			PID         int     `json:"pid"`
			Port        int     `json:"port"`
			Address     string  `json:"address"`
			Process     string  `json:"process"`
			Executable  string  `json:"executable"`
			CPUPercent  float64 `json:"cpuPercent"`
			RSS         int64   `json:"rss"`
			MonitoredBy string  `json:"monitoredBy"`
		} `json:"items"`
	}
	if json.Unmarshal([]byte(raw), &res) != nil || len(res.Items) == 0 {
		return nil
	}
	kind := firstOf(res.Kind, text(input, "kind"), "ports")
	titleMap := map[string]string{
		"ports": "本机监听端口", "processes": "本机运行进程", "services": "本机系统服务", "tasks": "本机计划任务",
	}
	if en {
		titleMap = map[string]string{
			"ports": "Listening Ports", "processes": "Running Processes", "services": "System Services", "tasks": "Scheduled Tasks",
		}
	}
	rows := make([]map[string]any, 0, min(len(res.Items), 24))
	for _, it := range res.Items[:min(len(res.Items), 24)] {
		rows = append(rows, map[string]any{
			"kind":        firstOf(it.Kind, kind),
			"name":        firstOf(it.DisplayName, it.Name, it.Process),
			"process":     it.Process,
			"pid":         it.PID,
			"port":        it.Port,
			"address":     it.Address,
			"state":       it.State,
			"startType":   it.StartType,
			"result":      it.Result,
			"cpuPercent":  math.Round(it.CPUPercent*10) / 10,
			"rss":         it.RSS,
			"executable":  it.Executable,
			"monitoredBy": it.MonitoredBy,
		})
	}
	sub := fmt.Sprintf("匹配 %d / 共 %d 项", res.Matched, res.Total)
	if en {
		sub = fmt.Sprintf("%d matched / %d total", res.Matched, res.Total)
	}
	if res.Collector.Hostname != "" {
		sub = res.Collector.Hostname + " · " + sub
	}
	fallbackTitle := "本机资源探测"
	if en {
		fallbackTitle = "Host Discovery"
	}
	return &assistantWidget{
		ID:       "w-" + callID,
		Kind:     "processes",
		Title:    firstOf(titleMap[kind], fallbackTitle),
		Subtitle: sub,
		Data: map[string]any{
			"kind":  kind,
			"total": res.Total,
			"items": rows,
		},
	}
}

func buildProcessListWidget(callID, raw string, en bool) *assistantWidget {
	var payload struct {
		Processes []struct {
			PID        int     `json:"pid"`
			Name       string  `json:"name"`
			Exe        string  `json:"exe"`
			CPUPercent float64 `json:"cpuPercent"`
			RSS        int64   `json:"rss"`
			Threads    int     `json:"threads"`
		} `json:"processes"`
	}
	if json.Unmarshal([]byte(raw), &payload) != nil || len(payload.Processes) == 0 {
		return nil
	}
	procs := payload.Processes
	slices.SortStableFunc(procs, func(a, b struct {
		PID        int     `json:"pid"`
		Name       string  `json:"name"`
		Exe        string  `json:"exe"`
		CPUPercent float64 `json:"cpuPercent"`
		RSS        int64   `json:"rss"`
		Threads    int     `json:"threads"`
	}) int {
		if b.RSS != a.RSS {
			if b.RSS > a.RSS {
				return 1
			}
			return -1
		}
		return 0
	})
	rows := make([]map[string]any, 0, min(len(procs), 24))
	for _, p := range procs[:min(len(procs), 24)] {
		rows = append(rows, map[string]any{
			"kind":       "process",
			"name":       p.Name,
			"process":    p.Name,
			"pid":        p.PID,
			"cpuPercent": math.Round(p.CPUPercent*10) / 10,
			"rss":        p.RSS,
			"threads":    p.Threads,
			"executable": p.Exe,
		})
	}
	title := "本机实时进程快照"
	sub := fmt.Sprintf("共采集 %d 个进程 · 按内存排序前 %d 项", len(procs), len(rows))
	if en {
		title = "Live Process Snapshot"
		sub = fmt.Sprintf("%d processes · top %d by memory", len(procs), len(rows))
	}
	return &assistantWidget{
		ID:       "w-" + callID,
		Kind:     "processes",
		Title:    title,
		Subtitle: sub,
		Data: map[string]any{
			"kind":  "processes",
			"total": len(procs),
			"items": rows,
		},
	}
}

func buildAlertsWidget(callID, raw string, en bool) *assistantWidget {
	var alerts []map[string]any
	if json.Unmarshal([]byte(raw), &alerts) != nil || len(alerts) == 0 {
		return nil
	}
	firing := 0
	rows := make([]map[string]any, 0, min(len(alerts), 16))
	for _, a := range alerts {
		if a["state"] == "firing" {
			firing++
		}
		if len(rows) < 16 {
			rows = append(rows, map[string]any{
				"id":             a["id"],
				"ruleId":         a["ruleId"],
				"targetId":       a["targetId"],
				"collectorId":    a["collectorId"],
				"state":          a["state"],
				"severity":       a["severity"],
				"summary":        a["summary"],
				"startedAt":      a["startedAt"],
				"resolvedAt":     a["resolvedAt"],
				"acknowledgedAt": a["acknowledgedAt"],
				"flapping":       a["flapping"],
			})
		}
	}
	title := "告警状态与快捷处置"
	sub := fmt.Sprintf("共 %d 条 · 触发中 %d 条", len(alerts), firing)
	if en {
		title = "Alerts & Quick Triage"
		sub = fmt.Sprintf("%d total · %d firing", len(alerts), firing)
	}
	return &assistantWidget{
		ID:       "w-" + callID,
		Kind:     "alerts",
		Title:    title,
		Subtitle: sub,
		Data: map[string]any{
			"firing": firing,
			"total":  len(alerts),
			"items":  rows,
		},
	}
}

func buildAlertDiagWidget(callID, raw string, en bool) *assistantWidget {
	var diag map[string]any
	if json.Unmarshal([]byte(raw), &diag) != nil {
		return nil
	}
	alert, ok := diag["alert"].(map[string]any)
	if !ok || len(alert) == 0 {
		return nil
	}
	diagMeta := map[string]any{}
	if reason, ok := diag["reason"].(string); ok && strings.TrimSpace(reason) != "" {
		diagMeta["reason"] = strings.TrimSpace(reason)
	}
	if host, ok := diag["hostname"].(string); ok && strings.TrimSpace(host) != "" {
		diagMeta["hostname"] = strings.TrimSpace(host)
	}
	if procs, ok := diag["processes"].([]any); ok && len(procs) > 0 {
		diagMeta["processes"] = procs[:min(len(procs), 5)]
	}
	if events, ok := diag["events"].([]any); ok && len(events) > 0 {
		diagMeta["events"] = events[:min(len(events), 5)]
	}
	if probes, ok := diag["probes"].([]any); ok && len(probes) > 0 {
		diagMeta["probes"] = probes[:min(len(probes), 5)]
	}
	if logs, ok := diag["logs"].([]any); ok && len(logs) > 0 {
		diagMeta["logs"] = logs[:min(len(logs), 6)]
	}
	title := "告警诊断包"
	if en {
		title = "Alert Diagnostic Bundle"
	}
	firing := 1
	if alert["state"] == "resolved" {
		firing = 0
	}
	return &assistantWidget{
		ID:       "w-" + callID,
		Kind:     "alerts",
		Title:    title,
		Subtitle: firstOf(fmt.Sprint(alert["summary"]), fmt.Sprint(alert["id"])),
		Data: map[string]any{
			"firing":      firing,
			"total":       1,
			"items":       []map[string]any{alert},
			"diagnostics": diagMeta,
		},
	}
}

func buildDevicesWidget(callID, raw string, en bool) *assistantWidget {
	var devices []map[string]any
	if json.Unmarshal([]byte(raw), &devices) != nil || len(devices) == 0 {
		return nil
	}
	trimmed := make([]map[string]any, 0, min(len(devices), 4))
	for _, d := range devices[:min(len(devices), 4)] {
		entry := map[string]any{
			"collectorId": d["collectorId"],
			"hostname":    d["hostname"],
			"os":          d["os"],
			"online":      d["online"],
			"cpu":         d["cpu"],
			"memory":      d["memory"],
			"swap":        d["swap"],
			"uptime":      d["uptime"],
			"disks":       d["disks"],
		}
		if procs, ok := d["processes"].([]any); ok && len(procs) > 0 {
			entry["processes"] = procs[:min(len(procs), 6)]
		}
		if containers, ok := d["containers"].([]any); ok && len(containers) > 0 {
			entry["containers"] = containers[:min(len(containers), 6)]
		}
		trimmed = append(trimmed, entry)
	}
	title := "设备实时资源遥测"
	sub := fmt.Sprintf("%d 台主机", len(devices))
	if en {
		title = "Device Resource Telemetry"
		sub = fmt.Sprintf("%d host(s)", len(devices))
	}
	return &assistantWidget{
		ID:       "w-" + callID,
		Kind:     "devices",
		Title:    title,
		Subtitle: sub,
		Data: map[string]any{
			"devices": trimmed,
		},
	}
}

func buildQueryWidget(callID string, input map[string]any, raw string, en bool) *assistantWidget {
	var q struct {
		Columns   []string `json:"columns"`
		Rows      [][]any  `json:"rows"`
		Truncated bool     `json:"truncated"`
	}
	if json.Unmarshal([]byte(raw), &q) != nil || len(q.Columns) == 0 {
		return nil
	}
	previewRows := q.Rows
	if len(previewRows) > 40 {
		previewRows = previewRows[:40]
	}
	title := "SQL 监控数据查询结果"
	sub := fmt.Sprintf("%d 列 · %d 行", len(q.Columns), len(q.Rows))
	if en {
		title = "SQL Query Results"
		sub = fmt.Sprintf("%d cols · %d rows", len(q.Columns), len(q.Rows))
	}
	return &assistantWidget{
		ID:       "w-" + callID,
		Kind:     "query",
		Title:    title,
		Subtitle: sub,
		Data: map[string]any{
			"sql":       text(input, "sql"),
			"columns":   q.Columns,
			"rows":      previewRows,
			"totalRows": len(q.Rows),
			"truncated": q.Truncated,
		},
	}
}

func buildTargetHistoryWidget(callID string, input map[string]any, raw string, en bool) *assistantWidget {
	var h struct {
		Probes []struct {
			TS        int64   `json:"ts"`
			Probe     string  `json:"probe"`
			OK        bool    `json:"ok"`
			LatencyMs float64 `json:"latencyMs"`
			Status    int     `json:"statusCode"`
		} `json:"probes"`
	}
	if json.Unmarshal([]byte(raw), &h) != nil || len(h.Probes) == 0 {
		return nil
	}
	slice := h.Probes
	if len(slice) > 30 {
		slice = slice[len(slice)-30:]
	}
	rows := make([][]any, 0, len(slice))
	for _, p := range slice {
		st := "ok"
		if !p.OK {
			st = "fail"
		}
		rows = append(rows, []any{p.Probe, st, p.Status, math.Round(p.LatencyMs*10) / 10})
	}
	target := firstOf(text(input, "target"), text(input, "targetId"), text(input, "id"))
	title := "探测历史趋势"
	cols := []string{"探测", "状态", "状态码", "延迟(ms)"}
	sub := fmt.Sprintf("最近 %d 次采样", len(rows))
	if target != "" {
		title += " · " + target
	}
	if en {
		title = "Probe History"
		if target != "" {
			title += " · " + target
		}
		cols = []string{"probe", "state", "code", "latency_ms"}
		sub = fmt.Sprintf("Latest %d samples", len(rows))
	}
	return &assistantWidget{
		ID:       "w-" + callID,
		Kind:     "query",
		Title:    title,
		Subtitle: sub,
		Data: map[string]any{
			"columns":   cols,
			"rows":      rows,
			"totalRows": len(h.Probes),
		},
	}
}

func buildStorageWidget(callID, raw string, en bool) *assistantWidget {
	var st struct {
		TotalBytes int64 `json:"totalBytes"`
		Tables     []struct {
			Name  string `json:"name"`
			Rows  int64  `json:"rows"`
			Bytes int64  `json:"bytes"`
		} `json:"tables"`
		Items []struct {
			Name  string `json:"name"`
			Bytes int64  `json:"bytes"`
			Rows  int64  `json:"rows"`
		} `json:"items"`
	}
	if json.Unmarshal([]byte(raw), &st) != nil {
		return nil
	}
	rows := make([][]any, 0)
	for _, t := range st.Tables {
		rows = append(rows, []any{t.Name, t.Rows, math.Round(float64(t.Bytes)/(1024*1024)*100) / 100})
	}
	if len(rows) == 0 {
		for _, it := range st.Items {
			rows = append(rows, []any{it.Name, it.Rows, math.Round(float64(it.Bytes)/(1024*1024)*100) / 100})
		}
	}
	if len(rows) == 0 {
		return nil
	}
	title := "监控存储占用明细"
	cols := []string{"存储项", "记录数", "占用(MB)"}
	sub := fmt.Sprintf("%d 项", len(rows))
	if st.TotalBytes > 0 {
		sub = fmt.Sprintf("总计 %.1f MB · %d 项", float64(st.TotalBytes)/(1024*1024), len(rows))
	}
	if en {
		title = "Storage Breakdown"
		cols = []string{"bucket", "rows", "size_mb"}
		sub = fmt.Sprintf("%d buckets", len(rows))
		if st.TotalBytes > 0 {
			sub = fmt.Sprintf("Total %.1f MB · %d buckets", float64(st.TotalBytes)/(1024*1024), len(rows))
		}
	}
	return &assistantWidget{
		ID:       "w-" + callID,
		Kind:     "query",
		Title:    title,
		Subtitle: sub,
		Data: map[string]any{
			"columns":   cols,
			"rows":      rows,
			"totalRows": len(rows),
		},
	}
}

func buildJobWidget(callID, toolName, raw string, en bool) *assistantWidget {
	if toolName == "list_job_days" {
		var days []struct {
			Day     string `json:"day"`
			Status  string `json:"status"`
			Runs    int    `json:"runs"`
			Summary string `json:"summary"`
		}
		if json.Unmarshal([]byte(raw), &days) != nil || len(days) == 0 {
			return nil
		}
		rows := make([][]any, 0, min(len(days), 30))
		for _, d := range days[:min(len(days), 30)] {
			rows = append(rows, []any{d.Day, d.Status, d.Runs, d.Summary})
		}
		title := "批处理任务运行记录"
		cols := []string{"日期", "状态", "次数", "说明"}
		sub := fmt.Sprintf("最近 %d 天", len(rows))
		if en {
			title = "Batch Job History"
			cols = []string{"day", "status", "runs", "summary"}
			sub = fmt.Sprintf("Latest %d days", len(rows))
		}
		return &assistantWidget{
			ID:       "w-" + callID,
			Kind:     "query",
			Title:    title,
			Subtitle: sub,
			Data: map[string]any{
				"columns":   cols,
				"rows":      rows,
				"totalRows": len(days),
			},
		}
	}
	return nil
}

func buildReceiptWidget(callID, toolName string, input map[string]any, raw string, en bool) *assistantWidget {
	var body map[string]any
	if json.Unmarshal([]byte(raw), &body) != nil {
		return nil
	}
	badges := []map[string]string{}
	addBadge := func(k, v string) {
		if strings.TrimSpace(v) != "" && v != "<nil>" {
			badges = append(badges, map[string]string{"label": k, "value": v})
		}
	}
	strField := func(m map[string]any, key string) string {
		if m == nil {
			return ""
		}
		v, _ := m[key].(string)
		return strings.TrimSpace(v)
	}
	title := assistantLabelForLang(toolName, map[bool]string{true: "en", false: "zh"}[en])
	href := ""
	switch toolName {
	case "add_monitor":
		mon, _ := body["monitor"].(map[string]any)
		id := firstOf(strField(mon, "id"), strField(body, "id"), text(input, "id"))
		name := firstOf(strField(mon, "name"), strField(body, "name"), text(input, "name"), id)
		created, _ := body["created"].(bool)
		if en {
			if created {
				title = "Monitor added · " + name
			} else {
				title = "Monitor updated · " + name
			}
		} else {
			if created {
				title = "已添加监控 · " + name
			} else {
				title = "已更新监控 · " + name
			}
		}
		href = firstOf(strField(body, "monitorUrl"), strField(mon, "monitorUrl"))
		if href == "" && id != "" {
			href = "#/monitors/" + id
		}
		if id != "" {
			addBadge("ID", id)
		}
		if board := strField(body, "board"); board != "" {
			addBadge(map[bool]string{true: "Board", false: "面板"}[en], board)
		}
		if rules, ok := mon["rules"].([]any); ok && len(rules) > 0 {
			addBadge(map[bool]string{true: "Rules", false: "规则"}[en], fmt.Sprintf("%d", len(rules)))
		} else if rules, ok := body["rules"].([]any); ok && len(rules) > 0 {
			addBadge(map[bool]string{true: "Rules", false: "规则"}[en], fmt.Sprintf("%d", len(rules)))
		}
	case "edit_monitor":
		id := firstOf(strField(body, "id"), text(input, "id"))
		name := firstOf(strField(body, "name"), text(input, "name"), id)
		title = map[bool]string{true: "Service updated · ", false: "已更新服务 · "}[en] + name
		if id != "" {
			href = "#/monitors/" + id
		}
		if role := strField(body, "role"); role != "" {
			addBadge(map[bool]string{true: "Role", false: "角色"}[en], role)
		}
		if entry := strField(body, "entry"); entry != "" {
			addBadge(map[bool]string{true: "Entry", false: "入口"}[en], entry)
		}
	case "remove_monitor":
		id := text(input, "id")
		title = map[bool]string{true: "Monitor removed", false: "已删除监控"}[en]
		addBadge("ID", id)
		href = "#/"
	case "create_board", "update_board":
		id := firstOf(strField(body, "id"), text(input, "id"))
		name := firstOf(strField(body, "name"), text(input, "name"), id)
		title = assistantLabelForLang(toolName, map[bool]string{true: "en", false: "zh"}[en]) + " · " + name
		if id != "" {
			href = "#/boards/" + id
		}
		if style := strField(body, "cardStyle"); style != "" {
			addBadge(map[bool]string{true: "Card", false: "卡片样式"}[en], style)
		}
	case "delete_board":
		title = map[bool]string{true: "Board deleted", false: "已删除面板"}[en]
		addBadge("ID", text(input, "id"))
		href = "#/"
	case "put_monitor_doc":
		id := text(input, "id")
		title = map[bool]string{true: "Service doc updated", false: "已更新服务文档"}[en]
		if id != "" {
			href = "#/monitors/" + id
			addBadge(map[bool]string{true: "Service", false: "服务"}[en], id)
		}
	case "ack_alert":
		title = map[bool]string{true: "Alert acknowledged", false: "已确认告警"}[en]
		addBadge(map[bool]string{true: "Alert", false: "告警"}[en], text(input, "id"))
		href = "#/alerts"
	case "silence":
		title = map[bool]string{true: "Silence created", false: "已创建告警静音"}[en]
		addBadge(map[bool]string{true: "Duration", false: "时长"}[en], text(input, "for"))
		addBadge(map[bool]string{true: "Reason", false: "原因"}[en], text(input, "reason"))
		href = "#/alerts"
	case "delete_silence":
		title = map[bool]string{true: "Silence removed", false: "已撤销静音"}[en]
		addBadge("ID", text(input, "id"))
		href = "#/alerts"
	case "create_dashboard", "put_dashboard":
		id := firstOf(strField(body, "id"), text(input, "id"))
		name := firstOf(strField(body, "title"), text(input, "title"), id)
		title = map[bool]string{true: "Dashboard saved · ", false: "已保存图表页 · "}[en] + name
		href = firstOf(strField(body, "url"), "#/views/"+id)
		if id != "" {
			addBadge("ID", id)
		}
	case "delete_dashboard":
		title = map[bool]string{true: "Dashboard deleted", false: "已删除图表页"}[en]
		addBadge("ID", text(input, "id"))
		href = "#/views"
	case "put_device_alerts":
		title = map[bool]string{true: "Device alert thresholds updated", false: "已更新设备预警阈值"}[en]
		href = "#/devices"
	case "restart_service":
		title = map[bool]string{true: "Service restart requested", false: "已发起服务重启"}[en]
		addBadge(map[bool]string{true: "Service", false: "服务"}[en], firstOf(text(input, "service"), text(input, "id")))
	case "feishu_save_chat":
		title = map[bool]string{true: "Feishu alert chat saved", false: "已保存飞书告警群"}[en]
		addBadge(map[bool]string{true: "Chat", false: "群聊"}[en], firstOf(text(input, "name"), text(input, "chatId")))
		href = "#/notifications"
	default:
		return nil
	}
	return &assistantWidget{
		ID:    "r-" + callID,
		Kind:  "receipt",
		Title: title,
		Data:  map[string]any{"tool": toolName, "href": href, "badges": badges},
	}
}
