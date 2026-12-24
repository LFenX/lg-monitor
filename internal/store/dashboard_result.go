// Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor

package store

import (
	"fmt"
	"math"
	"strings"

	"github.com/LFenX/lg-monitor/internal/rules"
)

func ValidatePanelResult(kind string, result rules.QueryResult) error {
	shown, numeric := kind, kind == "gauge" || kind == "sla"
	// Newer card types share the result contract of an existing one.
	switch kind {
	case "area", "trend", "heatmap":
		kind = "line"
	case "pie", "toplist":
		kind = "bar"
	case "gauge", "sla":
		kind = "stat"
	case "uptime_bar":
		kind = "timeline"
	case "markdown":
		kind = "table"
	}
	required := map[string][]string{"timeline": {"ts", "label", "state"}, "stat": {"value"}, "line": {"ts", "value"}, "bar": {"label", "value"}, "status_grid": {"label", "state"}, "table": {}, "alerts": {"summary", "severity", "state"}, "log": {"ts", "message"}}
	columns, known := required[kind]
	if !known {
		return fmt.Errorf("不支持的面板类型 %s", shown)
	}
	colIdx := make(map[string]int, len(result.Columns))
	hasDupOrEmpty := false
	for i, column := range result.Columns {
		if column == "" {
			hasDupOrEmpty = true
			continue
		}
		if _, dup := colIdx[column]; dup {
			hasDupOrEmpty = true
			continue
		}
		colIdx[column] = i
	}
	for _, column := range columns {
		if _, ok := colIdx[column]; !ok {
			return fmt.Errorf("面板 %s 要求列 %s；实际返回：%s", shown, strings.Join(columns, "、"), strings.Join(result.Columns, "、"))
		}
	}
	if hasDupOrEmpty {
		return fmt.Errorf("查询列名不能为空或重复；实际返回：%s", strings.Join(result.Columns, "、"))
	}
	if len(result.Columns) == 0 {
		return fmt.Errorf("查询没有返回有效列")
	}
	if kind == "stat" && len(result.Rows) > 1 {
		return fmt.Errorf("%s 查询只能返回一行，请使用聚合或 LIMIT 1", shown)
	}
	idxOf := func(name string) int {
		if idx, ok := colIdx[name]; ok {
			return idx
		}
		return -1
	}
	valueIdx := idxOf("value")
	tsIdx := idxOf("ts")
	labelIdx := idxOf("label")
	seriesIdx := idxOf("series")
	stateIdx := idxOf("state")
	summaryIdx := idxOf("summary")
	severityIdx := idxOf("severity")
	messageIdx := idxOf("message")
	colCount := len(result.Columns)

	isNumber := func(value any) bool {
		switch v := value.(type) {
		case int64:
			return true
		case float64:
			return !math.IsInf(v, 0) && !math.IsNaN(v)
		}
		return false
	}
	isText := func(value any) bool { _, ok := value.(string); return ok }
	for index, row := range result.Rows {
		if len(row) != colCount {
			return fmt.Errorf("第 %d 行：值数量与查询列数量不一致", index+1)
		}
		if kind == "stat" || kind == "line" || kind == "bar" {
			v := row[valueIdx]
			if v != nil && !isNumber(v) && !(kind == "stat" && !numeric && isText(v)) {
				return fmt.Errorf("第 %d 行：value 必须为有限数值或 null；stat 也可以是文字", index+1)
			}
		}
		if kind == "line" || kind == "log" || kind == "timeline" {
			var ts float64
			switch v := row[tsIdx].(type) {
			case int64:
				ts = float64(v)
			case float64:
				ts = v
			default:
				return fmt.Errorf("第 %d 行：ts 必须是 UTC Unix 毫秒整数", index+1)
			}
			if math.IsInf(ts, 0) || math.IsNaN(ts) || math.Trunc(ts) != ts || math.Abs(ts) > 8640000000000000 {
				return fmt.Errorf("第 %d 行：ts 必须是有效的 UTC Unix 毫秒整数", index+1)
			}
		}
		if (kind == "bar" || kind == "status_grid" || kind == "timeline") && !isText(row[labelIdx]) {
			return fmt.Errorf("第 %d 行：label 必须是文字", index+1)
		}
		if kind == "line" && seriesIdx >= 0 && row[seriesIdx] != nil && !isText(row[seriesIdx]) {
			return fmt.Errorf("第 %d 行：series 必须是文字或 null", index+1)
		}
		if kind == "status_grid" || kind == "timeline" {
			switch row[stateIdx] {
			case "up", "down", "unknown":
			default:
				return fmt.Errorf("第 %d 行：state 必须是 up、down 或 unknown", index+1)
			}
		}
		if kind == "alerts" {
			if !isText(row[summaryIdx]) {
				return fmt.Errorf("第 %d 行：summary 必须是文字", index+1)
			}
			switch row[severityIdx] {
			case "critical", "warning", "info":
			default:
				return fmt.Errorf("第 %d 行：severity 必须是 critical、warning 或 info", index+1)
			}
			switch row[stateIdx] {
			case "pending", "firing", "resolved":
			default:
				return fmt.Errorf("第 %d 行：state 必须是 pending、firing 或 resolved", index+1)
			}
		}
		if kind == "log" && !isText(row[messageIdx]) {
			return fmt.Errorf("第 %d 行：message 必须是文字", index+1)
		}
	}
	return nil
}
