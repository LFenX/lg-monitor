// Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor

package app

import (
	"encoding/json"
	"testing"
)

func TestBuildReceiptWidgetAddMonitorNestedBody(t *testing.T) {
	raw := `{"ok":true,"monitor":{"id":"api-core","name":"Core API","kind":"url"}}`
	w := buildReceiptWidget("t1", "add_monitor", map[string]any{"name": "Core API"}, raw, false)
	if w == nil {
		t.Fatalf("expected receipt widget for add_monitor")
	}
	if w.Kind != "receipt" {
		t.Fatalf("kind = %q, want receipt", w.Kind)
	}
	data, _ := w.Data.(map[string]any)
	if got, _ := data["href"].(string); got != "#/monitors/api-core" {
		t.Fatalf("href = %q, want #/monitors/api-core", got)
	}
	if got, _ := data["tool"].(string); got != "add_monitor" {
		t.Fatalf("tool = %q, want add_monitor", got)
	}

	wEn := buildReceiptWidget("t2", "silence", map[string]any{"target": "api-core", "for": "2h"}, `{"ok":true,"id":"sil-1"}`, true)
	if wEn == nil || wEn.Title == "" {
		t.Fatalf("expected English receipt widget for silence")
	}
}

func TestBuildAutoWidgetU57Coverage(t *testing.T) {
	// Alert diagnostics widget carries evidence summary
	diagJSON := `{"alert":{"id":"al-1","targetId":"pg","state":"firing","severity":"critical","summary":"PG down"},"reason":"connection refused","hostname":"host-1","processes":[{"name":"postgres"}],"events":[{"msg":"oom"}],"probes":[{"ok":false}],"logs":[{"line":"err"}]}`
	dw := buildAutoWidget("t-diag", "get_alert_diagnostics", map[string]any{"id": "al-1"}, diagJSON, "en")
	if dw == nil || dw.Kind != "alerts" {
		t.Fatalf("expected alerts diagnostic widget, got %+v", dw)
	}
	data, _ := dw.Data.(map[string]any)
	if data["diagnostics"] == nil {
		t.Fatalf("expected diagnostics payload in alert widget")
	}

	// Target history auto-widget produces query table
	histJSON := `{"probes":[{"ts":1700000000,"probe":"http","ok":true,"latencyMs":42,"statusCode":200},{"ts":1700000060,"probe":"http","ok":false,"latencyMs":0,"statusCode":503}]}`
	hw := buildAutoWidget("t-hist", "get_target_history", map[string]any{"id": "api"}, histJSON, "zh")
	if hw == nil || hw.Kind != "query" {
		t.Fatalf("expected query widget for get_target_history, got %+v", hw)
	}

	// Storage auto-widget
	storJSON := `{"totalBytes":10485760,"tables":[{"name":"probes","rows":12000,"bytes":8388608}]}`
	sw := buildAutoWidget("t-stor", "get_storage", map[string]any{}, storJSON, "en")
	if sw == nil || sw.Kind != "query" {
		t.Fatalf("expected query widget for get_storage, got %+v", sw)
	}

	// Job days auto-widget
	jobJSON := `[{"day":"2026-12-16","status":"ok","runs":11,"summary":"10 ok, 1 failed"}]`
	jw := buildAutoWidget("t-job", "list_job_days", map[string]any{"id": "nightly"}, jobJSON, "zh")
	if jw == nil || jw.Kind != "query" {
		t.Fatalf("expected query widget for list_job_days, got %+v", jw)
	}
}

func TestRewriteRemoteUIActionAndLabels(t *testing.T) {
	raw := json.RawMessage(`{"action":"focus","route":"#/monitors/pg","href":"#/boards/home","target":"PostgreSQL"}`)
	rewritten := rewriteRemoteUIAction(raw, "dev-42")
	var out map[string]any
	if err := json.Unmarshal(rewritten, &out); err != nil {
		t.Fatalf("unmarshal rewritten: %v", err)
	}
	if out["route"] != "#/cloud/dev-42/monitors/pg" {
		t.Fatalf("rewritten route = %v, want #/cloud/dev-42/monitors/pg", out["route"])
	}
	if out["href"] != "#/cloud/dev-42/boards/home" {
		t.Fatalf("rewritten href = %v, want #/cloud/dev-42/boards/home", out["href"])
	}

	if got := assistantLabelForLang("control_ui", "en"); got == "" || got == "control_ui" {
		t.Fatalf("expected readable en label for control_ui, got %q", got)
	}
	if got := assistantToolCategory("control_ui"); got != "ui" {
		t.Fatalf("category for control_ui = %q, want ui", got)
	}
	if got := assistantToolCategory("query_sql"); got != "sql" {
		t.Fatalf("category for query_sql = %q, want sql", got)
	}
}
