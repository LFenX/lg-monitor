// Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor

package app

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/LFenX/lg-monitor/internal/api"
	"github.com/LFenX/lg-monitor/internal/collector"
	"github.com/LFenX/lg-monitor/internal/config"
	"github.com/LFenX/lg-monitor/internal/rules"
	"github.com/LFenX/lg-monitor/internal/store"
	"github.com/modelcontextprotocol/go-sdk/mcp"
)

type mcpTestTransport struct {
	token  string
	status *atomic.Int32
}

func (transport mcpTestTransport) RoundTrip(request *http.Request) (*http.Response, error) {
	request = request.Clone(request.Context())
	request.Header.Set("Authorization", "Bearer "+transport.token)
	response, err := http.DefaultTransport.RoundTrip(request)
	if response != nil && transport.status != nil {
		transport.status.Store(int32(response.StatusCode))
	}
	return response, err
}

// allMCPTools is the full tool set; the native integration test checks the same number.
const allMCPTools = 107

func mcpSession(t *testing.T, address, token string, proxy bool, statuses ...*atomic.Int32) *mcp.ClientSession {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), time.Minute)
	t.Cleanup(cancel)
	client := mcp.NewClient(&mcp.Implementation{Name: "lgmon-test", Version: "fake"}, nil)
	var status *atomic.Int32
	if len(statuses) > 0 {
		status = statuses[0]
	}
	var transport mcp.Transport = &mcp.StreamableClientTransport{Endpoint: address + "/mcp", HTTPClient: &http.Client{Transport: mcpTestTransport{token: token, status: status}}, DisableStandaloneSSE: true, MaxRetries: -1}
	if proxy {
		caller, err := api.NewMCPHTTPClient(api.MCPHTTPClientOptions{BaseURL: address, Token: token})
		if err != nil {
			t.Fatal(err)
		}
		server, err := api.NewMCPServer(api.MCPOptions{Caller: caller})
		if err != nil {
			t.Fatal(err)
		}
		serverTransport, clientTransport := mcp.NewInMemoryTransports()
		session, err := server.Connect(ctx, serverTransport, nil)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { session.Close() })
		transport = clientTransport
	}
	session, err := client.Connect(ctx, transport, nil)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { session.Close() })
	return session
}

func mcpCall(t *testing.T, session *mcp.ClientSession, name string, arguments any, wantError bool) string {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	result, err := session.CallTool(ctx, &mcp.CallToolParams{Name: name, Arguments: arguments})
	if err != nil {
		t.Fatalf("%s: %v", name, err)
	}
	data, err := json.Marshal(result.StructuredContent)
	if err != nil || result.IsError != wantError || string(data) == "null" || len(result.Content) == 0 {
		t.Fatalf("%s: error=%t want=%t data=%s marshal=%v content=%+v", name, result.IsError, wantError, data, err, result.Content)
	}
	return string(data)
}

func TestMCPAllDefinedToolsUseRealHTTPBackend(t *testing.T) {
	for _, proxy := range []bool{false, true} {
		name := "streamable"
		if proxy {
			name = "stdio-http-proxy"
		}
		t.Run(name, func(t *testing.T) {
			now := time.UnixMilli(2000000000000)
			processes, _ := processLink(t, now)
			f := newAPIFixtureWithProcessSource(t, now, nil, processes)
			f.backend.options.Metrics = f.view
			operationSource, operationInput := attachMonitorOperations(t, f)
			importSnapshot := fakeServiceSwitch(t, now, 43210)
			f.backend.options.ServiceSwitch = serviceSwitchQueryFunc(func(context.Context, string) (config.ServiceSwitchSnapshot, error) { return importSnapshot, nil })
			f.samples(t)
			loadAPIDashboard(t, f, apiDashboardFixture)
			alert := rules.Alert{ID: "fake-alert", RuleID: "down", CollectorID: "fake-host", TargetID: "web", State: rules.StateFiring, Severity: "critical", StartedAt: f.now.Add(-time.Minute).UnixMilli(), Summary: "虚构故障"}
			if err := f.db.SaveTransition(context.Background(), alert, rules.Event{AlertID: alert.ID, TS: alert.StartedAt, Kind: rules.StateFiring, Message: alert.Summary}); err != nil {
				t.Fatal(err)
			}
			httpServer := httptest.NewServer(f.server)
			t.Cleanup(httpServer.Close)
			session := mcpSession(t, httpServer.URL, "fake-admin", proxy)
			tools, err := session.ListTools(context.Background(), nil)
			if err != nil || len(tools.Tools) != allMCPTools {
				t.Fatalf("tools=%d err=%v", len(tools.Tools), err)
			}
			// Both transports hand the agent the module map when it connects.
			if instructions := session.InitializeResult().Instructions; !strings.Contains(instructions, "- 内网共享：") || !strings.Contains(instructions, "start_here") {
				t.Fatalf("instructions over proxy=%v: %q", proxy, instructions)
			}
			for _, tool := range tools.Tools {
				if tool.Name == "restart_service" && (tool.Annotations == nil || tool.Annotations.ReadOnlyHint || tool.Annotations.DestructiveHint == nil || !*tool.Annotations.DestructiveHint || !tool.Annotations.IdempotentHint) {
					t.Fatal("service interruption metadata was not preserved", tool)
				}
			}
			listed := map[string]bool{}
			for _, tool := range tools.Tools {
				if tool.Description == "" || tool.InputSchema == nil || strings.Contains(tool.Name, "secret") || strings.Contains(tool.Name, "credentials") {
					t.Fatalf("invalid or secret-writing tool: %+v", tool)
				}
				listed[tool.Name] = true
			}
			called := map[string]bool{}
			call := func(name string, arguments any) string {
				called[name] = true
				return mcpCall(t, session, name, arguments, false)
			}
			call("list_service_operations", map[string]any{"id": "fake-host"})
			call("restart_service", map[string]any{"id": "fake-host", "requestId": operationInput.RequestID, "grantId": operationInput.GrantID, "version": operationInput.Version, "reason": operationInput.Reason, "confirmed": true})
			call("get_service_operation", map[string]any{"id": operationInput.RequestID})
			if operationSource.calls.Load() != 1 {
				t.Fatal("MCP operation did not dispatch exactly once")
			}
			if !strings.Contains(call("list_collectors", map[string]any{}), "fake-host") || !strings.Contains(call("list_targets", map[string]any{}), "web") {
				t.Fatal("collector or target missing")
			}
			call("list_rule_errors", map[string]any{})
			if !strings.Contains(call("export_metrics", map[string]any{}), "lgmon_target_state") {
				t.Fatal("MCP export did not read persisted target metrics")
			}
			call("get_target_history", map[string]any{"collector": "fake-host", "target": "web", "from": f.now.Add(-time.Minute).UnixMilli(), "to": f.now.UnixMilli(), "step": "raw"})
			processList := call("list_processes", map[string]any{"id": "fake-host", "name": "PYT"})
			var snapshot collector.ProcessList
			if err := json.Unmarshal([]byte(processList), &snapshot); err != nil || len(snapshot.Processes) != 2 || len(snapshot.Processes[0].Ports) != 1 || len(snapshot.Processes[0].Services) != 1 || strings.Contains(processList, "s3cret") || strings.Contains(processList, "cmdline") {
				t.Fatalf("process list=%s %v", processList, err)
			}
			f.now = f.now.Add(2 * time.Second)
			matched := call("test_target_match", map[string]any{"id": "fake-host", "match": map[string]any{"process": "python", "cmdline": "blog.py"}})
			if err := json.Unmarshal([]byte(matched), &snapshot); err != nil || len(snapshot.Processes) != 1 || snapshot.Processes[0].PID != 1234 || strings.Contains(matched, "s3cret") || strings.Contains(matched, "cmdline") {
				t.Fatalf("match=%s %v", matched, err)
			}
			call("validate_config", map[string]any{"files": map[string]any{"card-templates/not-present.yaml": nil}})
			var importPlan config.ServiceSwitchPreview
			if err := json.Unmarshal([]byte(call("preview_service_switch_import", map[string]any{"id": "fake-host", "publicProbes": false})), &importPlan); err != nil {
				t.Fatal(err)
			}
			f.now = f.now.Add(2 * time.Second)
			call("import_service_switch", map[string]any{"id": "fake-host", "sha256": importPlan.SHA256, "targetsVersion": importPlan.TargetsVersion, "publicProbes": false})
			query := call("query_sql", map[string]any{"sql": "SELECT :from AS start, :to AS finish, :collector AS host", "params": map[string]any{"range": "6h", "collector": "fake-host"}})
			var data api.QueryResult
			if err := json.Unmarshal([]byte(query), &data); err != nil || data.Params.To-data.Params.From != (6*time.Hour).Milliseconds() || data.Rows[0][2] != "fake-host" {
				t.Fatalf("query params=%s %v", query, err)
			}
			if !strings.Contains(call("get_schema", map[string]any{}), "v_target_current") {
				t.Fatal("database schema omitted")
			}
			call("list_alerts", map[string]any{"state": "all", "since": f.now.Add(-time.Hour).UnixMilli()})
			if !strings.Contains(call("get_alert_diagnostics", map[string]any{"id": "fake-alert"}), `"schemaVersion":1`) {
				t.Fatal("MCP diagnostics omitted version")
			}
			if !strings.Contains(call("get_alert_events", map[string]any{"alertId": "fake-alert", "limit": 1}), `"events":[]`) {
				t.Fatal("MCP event reader omitted empty legacy window")
			}
			call("ack_alert", map[string]any{"id": "fake-alert"})
			var createdSilence store.Silence
			if err := json.Unmarshal([]byte(call("silence", map[string]any{"rule": "down", "for": "1h", "reason": "虚构维护"})), &createdSilence); err != nil {
				t.Fatal(err)
			}
			call("delete_silence", map[string]any{"id": createdSilence.ID})
			call("get_metrics_history", map[string]any{"collector": "fake-host", "from": f.now.Add(-time.Minute).UnixMilli(), "to": f.now.UnixMilli(), "step": "raw"})
			for _, kind := range []string{"targets", "rules", "notifiers", "settings"} {
				document := call("get_config", map[string]any{"kind": kind})
				var value any
				if err := json.Unmarshal([]byte(document), &value); err != nil {
					t.Fatal(err)
				}
				call("put_config", map[string]any{"kind": kind, "config": value})
			}
			call("test_rule", map[string]any{"id": "down", "from": f.now.Add(-time.Minute).UnixMilli(), "to": f.now.UnixMilli()})
			call("feishu_check", map[string]any{"app": "fake-app"})
			call("feishu_list_chats", map[string]any{"app": "fake-app"})
			call("list_templates", map[string]any{})
			template := config.Template{ID: "mcp-card", Extends: "compact", Title: "MCP 虚构模板"}
			call("preview_template", map[string]any{"id": "draft", "template": template, "state": "resolved"})
			call("put_template", map[string]any{"id": template.ID, "template": template})
			call("get_template", map[string]any{"id": template.ID})
			call("test_notifier", map[string]any{"id": "fake-channel", "draft": template})
			f.now = f.now.Add(11 * time.Second)
			call("feishu_test_chat", map[string]any{"app": "fake-app", "chatId": "oc_fake_api", "draft": template, "state": "resolved"})
			call("feishu_save_chat", map[string]any{"app": "fake-app", "chatId": "oc_fake_api", "template": "compact", "rules": []string{"down"}})
			call("delete_template", map[string]any{"id": template.ID})
			if devices := call("list_devices", map[string]any{}); !strings.Contains(devices, "fake-host") {
				t.Fatal(devices)
			}
			call("get_device_alerts", map[string]any{})
			if saved := call("put_device_alerts", map[string]any{"memory": map[string]any{"enabled": true, "threshold": 93, "for": "2m"}}); !strings.Contains(saved, `"threshold":93`) {
				t.Fatal(saved)
			}
			// Without the cloud there are no other devices; the tool still answers with an empty list.
			if external := call("list_external_services", map[string]any{}); strings.TrimSpace(external) != "[]" {
				t.Fatal(external)
			}
			call("list_dashboards", map[string]any{})
			call("get_dashboard", map[string]any{"id": "overview"})
			panel := call("get_panel_data", map[string]any{"id": "overview", "panel": "healthy", "range": "1h", "collector": "fake-host"})
			if !strings.Contains(panel, `"version"`) || !strings.Contains(panel, `"value"`) {
				t.Fatal(panel)
			}
			if storageOut := call("get_storage", map[string]any{}); !strings.Contains(storageOut, `"dataBytes"`) {
				t.Fatal(storageOut)
			}
			call("list_archives", map[string]any{})
			call("extract_archive", map[string]any{"table": "target_status"})
			exerciseMCPIntents(t, f, call)
			exerciseMCPJobs(t, call)
			exerciseMCPTeams(t, f, proxy, called, call)
			exerciseMCPLAN(t, f, call, func(name string, arguments any) string {
				called[name] = true
				return mcpCall(t, session, name, arguments, true)
			})
			if assistant := call("get_assistant", map[string]any{}); !strings.Contains(assistant, `"engine":"codex"`) || !strings.Contains(assistant, `"dashscopeKey":false`) || strings.Contains(assistant, "FAKE") {
				t.Fatal(assistant)
			}
			called["configure_assistant"] = true
			if refused := mcpCall(t, session, "configure_assistant", map[string]any{"embeddingModel": "has space"}, true); !strings.Contains(refused, "embeddingModel") {
				t.Fatal(refused)
			}
			for name := range listed {
				if !called[name] {
					t.Errorf("listed tool %s was not called", name)
				}
			}
			alerts, err := f.view.Alerts(context.Background(), false)
			if err != nil || len(alerts) != 1 || alerts[0].AcknowledgedAt == 0 || len(f.client.sent) != 2 || f.manager.Snapshot().Notifiers[0].Template != "compact" {
				t.Fatalf("side effects missing: alerts=%+v sent=%d %v", alerts, len(f.client.sent), err)
			}
			if strings.Contains(f.logs.String(), "FAKE_PRIVATE_SECRET") || strings.Contains(f.logs.String(), "Bearer fake-admin") {
				t.Fatal("credentials leaked into logs")
			}
		})
	}
}

func TestMCPEssentialCreatesNamedBoardAndAddsMonitorWithoutManualSetup(t *testing.T) {
	f := newAPIFixture(t)
	f.samples(t)
	server := httptest.NewServer(f.server)
	t.Cleanup(server.Close)
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	t.Cleanup(cancel)
	client := mcp.NewClient(&mcp.Implementation{Name: "agent-onboarding-test", Version: "fake"}, nil)
	session, err := client.Connect(ctx, &mcp.StreamableClientTransport{Endpoint: server.URL + "/mcp/essential", HTTPClient: &http.Client{Transport: mcpTestTransport{token: "fake-config"}}, DisableStandaloneSSE: true, MaxRetries: -1}, nil)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = session.Close() })
	if boards := mcpCall(t, session, "list_boards", map[string]any{}, false); boards != "[]" {
		t.Fatalf("fixture already has boards: %s", boards)
	}
	var board api.BoardView
	if err := json.Unmarshal([]byte(mcpCall(t, session, "create_board", map[string]any{"name": "Agent 部门看板", "description": "由 Agent 创建"}, false)), &board); err != nil || board.ID == "" || board.Name != "Agent 部门看板" {
		t.Fatalf("agent could not create a named board: %v", err)
	}
	var added api.MonitorResult
	if err := json.Unmarshal([]byte(mcpCall(t, session, "add_monitor", map[string]any{"id": "agent-site", "name": "虚构服务", "port": 8080, "board": board.ID}, false)), &added); err != nil || added.Board != board.ID || added.BoardURL == "" {
		t.Fatalf("agent could not add to its own board: %v", err)
	}
	var loaded api.BoardView
	if err := json.Unmarshal([]byte(mcpCall(t, session, "get_board", map[string]any{"id": board.ID}, false)), &loaded); err != nil {
		t.Fatal(err)
	}
	found := false
	for _, item := range loaded.Items {
		found = found || item.ID == "agent-site"
	}
	if !found {
		t.Fatal("created monitor did not appear in the agent-created board")
	}
	// The default tool set can also help configure 波西米亚; it reports local Codex status and never echoes secrets.
	var assistant api.AssistantStatus
	if err := json.Unmarshal([]byte(mcpCall(t, session, "get_assistant", map[string]any{}, false)), &assistant); err != nil || assistant.Configured || assistant.Engine != "codex" || assistant.DashScopeKey || assistant.Name != "波西米亚" {
		t.Fatalf("assistant status=%+v %v", assistant, err)
	}
	if refused := mcpCall(t, session, "configure_assistant", map[string]any{"region": "mars"}, true); !strings.Contains(refused, "region") {
		t.Fatalf("bad region accepted: %s", refused)
	}
}

func TestMCPScopesValidationAndSharedNotificationLimit(t *testing.T) {
	f := newAPIFixture(t)
	operationSource, operationInput := attachMonitorOperations(t, f)
	loadAPIDashboard(t, f, apiDashboardFixture)
	httpServer := httptest.NewServer(f.server)
	t.Cleanup(httpServer.Close)
	read := mcpSession(t, httpServer.URL, "fake-read", false)
	editor := mcpSession(t, httpServer.URL, "fake-config", false)
	for _, session := range []*mcp.ClientSession{read, editor} {
		args := map[string]any{"id": "fake-host", "requestId": operationInput.RequestID, "grantId": operationInput.GrantID, "version": operationInput.Version, "reason": operationInput.Reason, "confirmed": true}
		if !strings.Contains(mcpCall(t, session, "restart_service", args, true), "insufficient_scope") || operationSource.calls.Load() != 0 {
			t.Fatal("read/config token reached service executor")
		}
	}
	for _, input := range []struct {
		name string
		args any
	}{
		{"ack_alert", map[string]any{"id": "fake-alert"}},
		{"silence", map[string]any{"for": "1h", "reason": "fake"}},
		{"put_config", map[string]any{"kind": "targets", "config": map[string]any{"targets": []any{}}}},
		{"test_notifier", map[string]any{"id": "fake-channel"}},
		{"feishu_check", map[string]any{"app": "fake-app"}},
		{"test_target_match", map[string]any{"id": "fake-host", "match": map[string]any{"process": "python", "cmdline": "blog.py"}}},
	} {
		if !strings.Contains(mcpCall(t, read, input.name, input.args, true), "insufficient_scope") {
			t.Fatalf("%s bypassed scope", input.name)
		}
	}
	if !strings.Contains(mcpCall(t, editor, "put_config", map[string]any{"kind": "settings", "config": map[string]any{}}, true), "insufficient_scope") {
		t.Fatal("config token wrote admin settings")
	}
	for _, input := range []struct {
		name string
		args any
	}{
		{"get_config", map[string]any{"kind": "../settings"}},
		{"get_dashboard", map[string]any{"id": "../overview"}},
		{"query_sql", map[string]any{"sql": 7}},
		{"list_targets", map[string]any{"token": "FAKE_PRIVATE_SECRET"}},
		{"put_config", map[string]any{"kind": "notifiers", "config": map[string]any{"secret": "FAKE_PRIVATE_SECRET"}}},
	} {
		result := mcpCall(t, editor, input.name, input.args, true)
		if !strings.Contains(result, "invalid_arguments") || strings.Contains(result, "FAKE_PRIVATE_SECRET") {
			t.Fatal(result)
		}
	}
	if !strings.Contains(mcpCall(t, read, "query_sql", map[string]any{"sql": "DELETE FROM collectors"}, true), "invalid_query") {
		t.Fatal("MCP SQL was writable")
	}
	if !strings.Contains(mcpCall(t, read, "get_panel_data", map[string]any{"id": "overview", "panel": "columns"}, true), "panel_columns") {
		t.Fatal("panel contract error was hidden")
	}
	f.request(t, "POST", "/api/v1/notifiers/fake-channel/test", "config", "{}", 200)
	limited := mcpCall(t, editor, "feishu_test_chat", map[string]any{"app": "fake-app", "chatId": "oc_fake_api"}, true)
	if !strings.Contains(limited, "notification_rate_limited") || len(f.client.sent) != 1 {
		t.Fatal("MCP bypassed shared HTTP notification limit")
	}
	if f.files.writes != 0 {
		t.Fatal("invalid or unauthorized tools modified config")
	}
}

func TestMCPMissingCredentialsDirectUserToWebOrCLI(t *testing.T) {
	f := newAPIFixture(t)
	delete(f.vault.values, "fake-ref")
	server := httptest.NewServer(f.server)
	t.Cleanup(server.Close)
	session := mcpSession(t, server.URL, "fake-config", false)
	for _, test := range []struct {
		name   string
		args   any
		failed bool
	}{
		{"feishu_check", map[string]any{"app": "fake-app"}, true},
		{"test_notifier", map[string]any{"id": "fake-channel"}, false},
	} {
		result := mcpCall(t, session, test.name, test.args, test.failed)
		if !strings.Contains(result, "lgmon feishu setup") || !strings.Contains(result, "网页") || strings.Contains(result, "FAKE_PRIVATE_SECRET") {
			t.Fatal("missing credentials did not direct the user to a protected input")
		}
	}
	if len(f.client.sent) != 0 || f.vault.setCalls != 0 || f.files.writes != 0 {
		t.Fatal("MCP attempted to write credentials or send without credentials")
	}
}
