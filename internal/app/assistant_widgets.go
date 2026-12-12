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
func buildAutoWidget(callID, toolName string, input map[string]any, rawOutput string) *assistantWidget {
	raw := strings.TrimSpace(rawOutput)
	if raw == "" || (raw[0] != '{' && raw[0] != '[') {
		return nil
	}
	var w *assistantWidget
	switch toolName {
	case "list_monitors":
		w = buildMonitorsWidget(callID, "服务实时状态", raw)
	case "get_board":
		w = buildBoardWidget(callID, raw)
	case "get_monitor":
		w = buildSingleMonitorWidget(callID, raw)
	case "explore":
		w = buildExploreWidget(callID, input, raw)
	case "list_processes":
		w = buildProcessListWidget(callID, raw)
	case "list_alerts":
		w = buildAlertsWidget(callID, raw)
	case "get_alert_diagnostics":
		w = buildAlertDiagWidget(callID, raw)
	case "list_devices":
		w = buildDevicesWidget(callID, raw)
	case "query_sql":
		w = buildQueryWidget(callID, input, raw)
	case "add_monitor", "edit_monitor", "create_board", "update_board", "put_monitor_doc", "ack_alert", "silence":
		w = buildReceiptWidget(callID, toolName, input, raw)
	}
	if w != nil && w.Source == "" {
		w.Source = "auto"
	}
	return w
}

func buildMonitorsWidget(callID, title, raw string) *assistantWidget {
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
		Subtitle: formatServiceSummary(len(rows), up, down, unknown),
		Data: map[string]any{
			"summary": map[string]int{"total": len(rows), "up": up, "down": down, "unknown": unknown},
			"items":   rows[:min(len(rows), 24)],
			"more":    max(0, len(rows)-24),
		},
	}
}

func formatServiceSummary(total, up, down, unknown int) string {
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

func buildBoardWidget(callID, raw string) *assistantWidget {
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
	sub := fmt.Sprintf("正常 %d · 异常 %d", up, down)
	if board.Summary.Uptime != nil {
		sub += fmt.Sprintf(" · 24h 可用率 %.1f%%", *board.Summary.Uptime)
	}
	return &assistantWidget{
		ID:       "w-" + callID,
		Kind:     "services",
		Title:    "面板 · " + firstOf(board.Name, board.ID),
		Subtitle: sub,
		Data: map[string]any{
			"boardId": board.ID,
			"summary": map[string]int{"total": len(rows), "up": up, "down": down, "unknown": unknown},
			"items":   rows[:min(len(rows), 24)],
			"more":    max(0, len(rows)-24),
		},
	}
}

func buildSingleMonitorWidget(callID, raw string) *assistantWidget {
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
		sub += fmt.Sprintf("平均 %.0fms", *detail.LatencyAvg)
	}
	return &assistantWidget{
		ID:       "w-" + callID,
		Kind:     "services",
		Title:    "服务详情 · " + firstOf(name, fmt.Sprint(detail.Monitor["id"])),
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

func buildExploreWidget(callID string, input map[string]any, raw string) *assistantWidget {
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
	rows := make([]map[string]any, 0, min(len(res.Items), 20))
	for _, it := range res.Items[:min(len(res.Items), 20)] {
		rows = append(rows, map[string]any{
			"kind":        firstOf(it.Kind, kind),
			"name":        firstOf(it.DisplayName, it.Name, it.Process),
			"process":     it.Process,
			"pid":         it.PID,
			"port":        it.Port,
			"address":     it.Address,
			"state":       it.State,
			"cpuPercent":  math.Round(it.CPUPercent*10) / 10,
			"rss":         it.RSS,
			"executable":  it.Executable,
			"monitoredBy": it.MonitoredBy,
		})
	}
	sub := fmt.Sprintf("匹配 %d / 共 %d 项", res.Matched, res.Total)
	if res.Collector.Hostname != "" {
		sub = res.Collector.Hostname + " · " + sub
	}
	return &assistantWidget{
		ID:       "w-" + callID,
		Kind:     "processes",
		Title:    firstOf(titleMap[kind], "本机资源探测"),
		Subtitle: sub,
		Data: map[string]any{
			"kind":  kind,
			"total": res.Total,
			"items": rows,
		},
	}
}

func buildProcessListWidget(callID, raw string) *assistantWidget {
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
	rows := make([]map[string]any, 0, min(len(procs), 20))
	for _, p := range procs[:min(len(procs), 20)] {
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
	return &assistantWidget{
		ID:       "w-" + callID,
		Kind:     "processes",
		Title:    "本机实时进程快照",
		Subtitle: fmt.Sprintf("共采集 %d 个进程 · 按内存排序前 %d 项", len(procs), len(rows)),
		Data: map[string]any{
			"kind":  "processes",
			"total": len(procs),
			"items": rows,
		},
	}
}

func buildAlertsWidget(callID, raw string) *assistantWidget {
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
	return &assistantWidget{
		ID:       "w-" + callID,
		Kind:     "alerts",
		Title:    "告警状态与快捷处置",
		Subtitle: fmt.Sprintf("共 %d 条 · 触发中 %d 条", len(alerts), firing),
		Data: map[string]any{
			"firing": firing,
			"total":  len(alerts),
			"items":  rows,
		},
	}
}

func buildAlertDiagWidget(callID, raw string) *assistantWidget {
	var diag map[string]any
	if json.Unmarshal([]byte(raw), &diag) != nil {
		return nil
	}
	alert, ok := diag["alert"].(map[string]any)
	if !ok || len(alert) == 0 {
		return nil
	}
	return &assistantWidget{
		ID:       "w-" + callID,
		Kind:     "alerts",
		Title:    "告警诊断包",
		Subtitle: fmt.Sprint(alert["summary"]),
		Data: map[string]any{
			"firing": 1,
			"total":  1,
			"items":  []map[string]any{alert},
		},
	}
}

func buildDevicesWidget(callID, raw string) *assistantWidget {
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
	return &assistantWidget{
		ID:       "w-" + callID,
		Kind:     "devices",
		Title:    "设备实时资源遥测",
		Subtitle: fmt.Sprintf("%d 台主机", len(devices)),
		Data: map[string]any{
			"devices": trimmed,
		},
	}
}

func buildQueryWidget(callID string, input map[string]any, raw string) *assistantWidget {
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
	return &assistantWidget{
		ID:       "w-" + callID,
		Kind:     "query",
		Title:    "SQL 监控数据查询结果",
		Subtitle: fmt.Sprintf("%d 列 · %d 行", len(q.Columns), len(q.Rows)),
		Data: map[string]any{
			"sql":       text(input, "sql"),
			"columns":   q.Columns,
			"rows":      previewRows,
			"totalRows": len(q.Rows),
			"truncated": q.Truncated,
		},
	}
}

func buildReceiptWidget(callID, toolName string, input map[string]any, raw string) *assistantWidget {
	var body map[string]any
	if json.Unmarshal([]byte(raw), &body) != nil {
		return nil
	}
	badges := []map[string]string{}
	addBadge := func(k, v string) {
		if strings.TrimSpace(v) != "" {
			badges = append(badges, map[string]string{"label": k, "value": v})
		}
	}
	title := assistantLabel(toolName)
	href := ""
	switch toolName {
	case "add_monitor":
		id, _ := body["id"].(string)
		name := firstOf(fmt.Sprint(body["name"]), text(input, "name"), id)
		if name == "<nil>" {
			name = id
		}
		title = "已添加监控 · " + name
		if id != "" {
			href = "#/monitors/" + id
			addBadge("ID", id)
		}
		if board, ok := body["board"].(string); ok && board != "" {
			addBadge("面板", board)
		}
		if rules, ok := body["rules"].([]any); ok && len(rules) > 0 {
			addBadge("规则", fmt.Sprintf("%d 条", len(rules)))
		}
	case "edit_monitor":
		id, _ := body["id"].(string)
		name, _ := body["name"].(string)
		title = "已更新服务 · " + firstOf(name, id)
		if id != "" {
			href = "#/monitors/" + id
		}
		if role, ok := body["role"].(string); ok && role != "" {
			addBadge("角色", role)
		}
		if entry, ok := body["entry"].(string); ok && entry != "" {
			addBadge("入口", entry)
		}
	case "create_board", "update_board":
		id, _ := body["id"].(string)
		name, _ := body["name"].(string)
		title = assistantLabel(toolName) + " · " + firstOf(name, id)
		if id != "" {
			href = "#/boards/" + id
		}
		if style, ok := body["cardStyle"].(string); ok && style != "" {
			addBadge("卡片样式", style)
		}
	case "put_monitor_doc":
		id := text(input, "id")
		title = "已更新服务文档"
		if id != "" {
			href = "#/monitors/" + id
			addBadge("服务", id)
		}
	case "ack_alert":
		title = "已确认告警"
		addBadge("告警", text(input, "id"))
		href = "#/alerts"
	case "silence":
		title = "已创建告警静音"
		addBadge("时长", text(input, "for"))
		addBadge("原因", text(input, "reason"))
		href = "#/alerts"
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
