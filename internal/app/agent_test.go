// Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor

package app

import (
	"bufio"
	"context"
	"encoding/json"
	"io"
	"io/fs"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"sync"
	"testing"
	"testing/fstest"
	"time"
	"unicode/utf8"

	"github.com/LFenX/lg-monitor/docs"
	"github.com/LFenX/lg-monitor/internal/api"
	"github.com/LFenX/lg-monitor/internal/blueprint"
	"github.com/LFenX/lg-monitor/internal/codex"
	"github.com/LFenX/lg-monitor/internal/collector"
	"github.com/LFenX/lg-monitor/internal/config"
	"github.com/LFenX/lg-monitor/internal/pipeline"
)

func exerciseMCPIntents(t *testing.T, f *apiFixture, call func(string, any) string) {
	t.Helper()
	if guide := call("start_here", map[string]any{}); !strings.Contains(guide, "add_monitor") || !strings.Contains(guide, `"canConfigure":true`) {
		t.Fatalf("guide=%s", guide)
	}
	if ports := call("explore", map[string]any{"kind": "ports", "q": "8080"}); !strings.Contains(ports, `"port":8080`) || !strings.Contains(ports, `"suggest"`) {
		t.Fatalf("explore=%s", ports)
	}
	var added api.MonitorResult
	if err := json.Unmarshal([]byte(call("add_monitor", map[string]any{"name": "虚构博客", "port": 8080, "collector": "fake-host"})), &added); err != nil || added.Monitor.ID != "port-8080" || added.Board != "main" || !added.BoardCreated || !strings.HasSuffix(added.MonitorURL, "/#/monitors/port-8080") {
		t.Fatalf("added=%+v %v", added, err)
	}
	if !strings.Contains(call("list_monitors", map[string]any{}), "port-8080") {
		t.Fatal("new monitor missing")
	}
	if detail := call("get_monitor", map[string]any{"id": "port-8080"}); !strings.Contains(detail, `"slots":[{`) || !strings.Contains(detail, `"days":[{`) {
		t.Fatalf("get_monitor=%s", detail)
	}
	if !strings.Contains(call("list_dashboard_templates", map[string]any{}), "services") {
		t.Fatal("templates missing")
	}
	call("create_dashboard", map[string]any{"template": "system", "theme": "terminal"})
	call("put_dashboard", map[string]any{"id": "mcp-board", "title": "MCP 面板", "panels": []map[string]any{{"id": "cpu", "type": "gauge", "title": "CPU", "width": 6, "unit": "percent", "query": "SELECT cpu AS value FROM system_metrics ORDER BY ts DESC LIMIT 1"}}})
	call("delete_dashboard", map[string]any{"id": "mcp-board"})
	if boards := call("list_boards", map[string]any{}); !strings.Contains(boards, `"id":"main"`) {
		t.Fatalf("boards=%s", boards)
	}
	if created := call("create_board", map[string]any{"name": "MCP 面板", "id": "mcp-view"}); !strings.Contains(created, `"id":"mcp-view"`) {
		t.Fatalf("create_board=%s", created)
	}
	if updated := call("update_board", map[string]any{"id": "mcp-view", "add": []string{"port-8080"}}); !strings.Contains(updated, `"monitors":["port-8080"]`) {
		t.Fatalf("update_board=%s", updated)
	}
	if view := call("get_board", map[string]any{"id": "mcp-view"}); !strings.Contains(view, `"items":[{`) {
		t.Fatalf("get_board=%s", view)
	}
	call("delete_board", map[string]any{"id": "mcp-view"})
	if renamed := call("edit_monitor", map[string]any{"id": "port-8080", "name": "虚构官网"}); !strings.Contains(renamed, `"name":"虚构官网"`) {
		t.Fatalf("edit_monitor=%s", renamed)
	}
	// A service document round-trips, shows on the monitor, and goes away with it.
	doc := "# 虚构官网\n\n## 怎么启动\n\n依赖 [[web]]。\n\n```deps\n```\n"
	if written := call("put_monitor_doc", map[string]any{"id": "port-8080", "markdown": doc}); !strings.Contains(written, "怎么启动") {
		t.Fatalf("put_monitor_doc=%s", written)
	}
	if read := call("get_monitor_doc", map[string]any{"id": "port-8080"}); !strings.Contains(read, `"markdown":"# 虚构官网`) {
		t.Fatalf("get_monitor_doc=%s", read)
	}
	if listed := call("list_monitors", map[string]any{}); !strings.Contains(listed, `"hasDoc":true`) {
		t.Fatalf("list_monitors=%s", listed)
	}
	call("remove_monitor", map[string]any{"id": "port-8080"})
	if slices.ContainsFunc(f.manager.Snapshot().Targets, func(target config.Target) bool { return target.ID == "port-8080" }) {
		t.Fatal("monitor was not removed")
	}
	if _, ok := f.manager.Snapshot().Docs["port-8080"]; ok {
		t.Fatal("the removed monitor's document stayed")
	}
}

func TestAgentWorkflowBuildsCompleteMonitorsAndWorkingDashboards(t *testing.T) {
	now := time.UnixMilli(2000000000000)
	processes, _ := processLink(t, now)
	f := newAPIFixtureWithProcessSource(t, now, nil, processes)
	f.samples(t)
	for i, service := range []collector.Service{
		{Name: "fake-db", DisplayName: "虚构数据库", State: collector.ServiceStopped, StartType: "automatic"},
		{Name: "fake-cache", DisplayName: "虚构缓存", State: collector.ServiceRunning, StartType: "manual", PID: 77},
	} {
		value := service
		if err := f.db.Write(context.Background(), pipeline.Message{CollectorID: "fake-host", Seq: uint64(20 + i), TS: now.UnixMilli(), Kind: pipeline.KindServiceStatus, ServiceStatus: &value}); err != nil {
			t.Fatal(err)
		}
	}
	if err := f.db.Flush(context.Background()); err != nil {
		t.Fatal(err)
	}

	var guide api.Guide
	if err := json.Unmarshal(f.request(t, "GET", "/api/v1/guide", "read", "", 200).Body.Bytes(), &guide); err != nil || guide.CanConfigure || len(guide.Steps) != 5 || guide.State.Monitors != 1 {
		t.Fatalf("guide=%+v %v", guide, err)
	}
	// start_here hands the agent the whole module map, not just the first steps.
	if len(guide.Modules) != len(api.MCPModules) || !strings.Contains(strings.Join(guide.Workflow, ""), "问用户") {
		t.Fatalf("guide modules=%d workflow=%v", len(guide.Modules), guide.Workflow)
	}
	var services api.ExploreResult
	if err := json.Unmarshal(f.request(t, "GET", "/api/v1/explore?kind=services&state=attention", "read", "", 200).Body.Bytes(), &services); err != nil || services.Total != 2 || services.Matched != 1 || services.Items[0].Name != "fake-db" || services.Items[0].Suggest == nil || services.Items[0].Suggest.Service != "fake-db" {
		t.Fatalf("services=%+v %v", services, err)
	}
	f.request(t, "GET", "/api/v1/explore?kind=everything", "read", "", 400)

	f.request(t, "POST", "/api/v1/monitors", "read", `{"name":"虚构接口","port":9000}`, 403)
	missing := f.request(t, "POST", "/api/v1/monitors", "config", `{"name":"虚构接口"}`, 400)
	if !strings.Contains(missing.Body.String(), "explore") {
		t.Fatal("missing-target error does not point to explore:", missing.Body.String())
	}
	var created api.MonitorResult
	response := f.request(t, "POST", "/api/v1/monitors", "config", `{"name":"Fake API","url":"https://fake.example.test/health"}`, 200)
	if err := json.Unmarshal(response.Body.Bytes(), &created); err != nil || !created.Created || created.Board != "main" || created.NotifierCreated != "" {
		t.Fatalf("created=%+v %v", created, err)
	}
	snapshot := f.manager.Snapshot()
	rulesFor := func(target string) []string {
		var ids []string
		for _, rule := range f.manager.Snapshot().Rules {
			if rule.Target == target {
				ids = append(ids, rule.ID+"→"+strings.Join(rule.Notify, ","))
			}
		}
		slices.Sort(ids)
		return ids
	}
	if got := rulesFor("fake-api"); !slices.Equal(got, []string{"fake-api-cert-expiry→fake-channel", "fake-api-unreachable→fake-channel"}) {
		t.Fatalf("rules=%v", got)
	}
	if !slices.ContainsFunc(snapshot.Rules, func(rule config.Rule) bool { return rule.ID == "down" }) || len(snapshot.Notifiers) != 1 {
		t.Fatal("existing rules or channels were not preserved")
	}
	// The same ID with a different shape updates in place and drops rules that no longer apply.
	f.request(t, "POST", "/api/v1/monitors", "config", `{"name":"Fake API","id":"fake-api","port":9000}`, 200)
	if got := rulesFor("fake-api"); !slices.Equal(got, []string{"fake-api-unreachable→fake-channel"}) {
		t.Fatalf("updated rules=%v", got)
	}
	var monitors []api.Monitor
	if err := json.Unmarshal(f.request(t, "GET", "/api/v1/monitors", "read", "", 200).Body.Bytes(), &monitors); err != nil || len(monitors) != 2 {
		t.Fatalf("monitors=%+v %v", monitors, err)
	}
	// The fixture's second collector went quiet an hour ago: its rows say the data stopped, not "waiting".
	checkedOffline := false
	for _, monitor := range monitors {
		for _, host := range monitor.Hosts {
			if host.CollectorID == "fake-pending" {
				checkedOffline = true
				if !host.Offline || host.State != "unknown" || !strings.Contains(host.Reason, "采集器离线") {
					t.Fatalf("offline host row=%+v", host)
				}
			} else if host.Offline {
				t.Fatalf("online host marked offline: %+v", host)
			}
		}
	}
	if !checkedOffline {
		t.Fatal("no monitor row for the offline collector")
	}

	for _, template := range blueprint.Templates() {
		body := map[string]string{"template": template.ID}
		if template.Targeted {
			// One targeted copy proves the filter; the plain one below covers the whole category.
			filtered, _ := json.Marshal(map[string]string{"template": template.ID, "target": "web"})
			f.request(t, "POST", "/api/v1/dashboards", "config", string(filtered), 200)
		}
		data, _ := json.Marshal(body)
		var page api.DashboardResult
		if err := json.Unmarshal(f.request(t, "POST", "/api/v1/dashboards", "config", string(data), 200).Body.Bytes(), &page); err != nil || page.URL == "" {
			t.Fatalf("%s: %+v %v", template.ID, page, err)
		}
		var definition api.DashboardDefinition
		if err := json.Unmarshal(f.request(t, "GET", "/api/v1/dashboards/"+page.ID, "read", "", 200).Body.Bytes(), &definition); err != nil || definition.Theme != "" {
			t.Fatalf("%s definition=%+v %v", template.ID, definition, err)
		}
		for _, panel := range definition.Panels {
			f.request(t, "GET", "/api/v1/dashboards/"+page.ID+"/panels/"+panel.ID+"/data?range=6h&collector=fake-host", "read", "", 200)
		}
	}
	f.request(t, "POST", "/api/v1/dashboards", "config", `{"template":"system","target":"web"}`, 400)
	f.request(t, "POST", "/api/v1/dashboards", "config", `{"template":"services","target":"nope"}`, 400)

	bad := f.request(t, "PUT", "/api/v1/dashboards/bad-board", "config", `{"id":"bad-board","title":"错误","panels":[{"id":"trend-card","type":"trend","title":"X","width":6,"query":"SELECT ts, cpu AS amount FROM system_metrics"}]}`, 422)
	if !strings.Contains(bad.Body.String(), "trend-card") || !strings.Contains(bad.Body.String(), "value") {
		t.Fatal("query failure does not name the card and column:", bad.Body.String())
	}
	if _, exists := f.files.MapFS["dashboards/bad-board.yaml"]; exists {
		t.Fatal("a failing dashboard was written")
	}

	f.request(t, "DELETE", "/api/v1/monitors/fake-api", "config", "", 200)
	if got := rulesFor("fake-api"); len(got) != 0 {
		t.Fatalf("rules left behind: %v", got)
	}
	if _, exists := f.files.MapFS["dashboards/websites.yaml"]; !exists {
		t.Fatal("the shared websites board must outlive one monitor")
	}

	// A page narrowed to one monitor would only show empty cards once the monitor is gone.
	if _, exists := f.files.MapFS["dashboards/services-web.yaml"]; !exists {
		t.Fatal("the targeted services board was not written")
	}
	removed := f.request(t, "DELETE", "/api/v1/monitors/web", "config", "", 200)
	if !strings.Contains(removed.Body.String(), "2 页面板") {
		t.Fatal("removal does not mention the narrowed boards:", removed.Body.String())
	}
	for _, page := range []string{"services-web", "websites-web"} {
		if _, exists := f.files.MapFS["dashboards/"+page+".yaml"]; exists {
			t.Fatal("a board narrowed to a removed monitor was left behind:", page)
		}
	}
	if _, exists := f.files.MapFS["dashboards/services.yaml"]; !exists {
		t.Fatal("the shared services board must outlive one monitor")
	}
}

func TestAddMonitorCreatesDesktopChannelWhenNoneExists(t *testing.T) {
	f := newAPIFixture(t)
	f.files.MapFS["rules.yaml"] = &fstest.MapFile{Data: []byte("rules: []\n")}
	f.files.MapFS["notifiers.yaml"] = &fstest.MapFile{Data: []byte("notifiers: []\n")}
	if err := f.manager.Reload(); err != nil {
		t.Fatal(err)
	}
	var result api.MonitorResult
	if err := json.Unmarshal(f.request(t, "POST", "/api/v1/monitors", "config", `{"name":"nginx","process":"nginx.exe","dashboard":false}`, 200).Body.Bytes(), &result); err != nil || result.NotifierCreated != "desktop" || result.Board != "main" {
		t.Fatalf("result=%+v %v", result, err)
	}
	snapshot := f.manager.Snapshot()
	if len(snapshot.Notifiers) != 1 || snapshot.Notifiers[0].Type != "toast" || len(snapshot.Rules) != 1 || snapshot.Rules[0].Type != "process_absent" {
		t.Fatalf("notifiers=%+v rules=%+v", snapshot.Notifiers, snapshot.Rules)
	}
}

type fakeCodexRuntime struct {
	mu       sync.Mutex
	probe    codex.ProbeResult
	probeErr error
	requests []codex.TurnRequest
	onTurn   func(ctx context.Context, req codex.TurnRequest, cb codex.Callbacks) error
}

func defaultFakeProbe() codex.ProbeResult {
	return codex.ProbeResult{
		Installed:     true,
		LoggedIn:      true,
		AuthMode:      "chatgpt",
		Account:       "ChatGPT (prolite)",
		Version:       "0.177.1",
		BinaryPath:    "/fake/codex",
		CodexHome:     "/fake/.codex",
		DefaultModel:  "gpt-5.3-codex",
		DefaultEffort: "medium",
		Models: []codex.ModelInfo{
			{ID: "gpt-5.3-codex", DisplayName: "GPT-5.3 Codex", DefaultEffort: "medium", Efforts: []string{"low", "medium", "high"}, IsDefault: true},
			{ID: "gpt-6.3-astra", DisplayName: "GPT-6.3 Astra", DefaultEffort: "high", Efforts: []string{"low", "medium", "high", "xhigh"}},
		},
	}
}

func (f *fakeCodexRuntime) Probe(_ context.Context, _ codex.LaunchConfig) (codex.ProbeResult, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.probeErr != nil {
		return codex.ProbeResult{}, f.probeErr
	}
	return f.probe, nil
}

func (f *fakeCodexRuntime) RunTurn(ctx context.Context, req codex.TurnRequest, cb codex.Callbacks) error {
	f.mu.Lock()
	f.requests = append(f.requests, req)
	fn := f.onTurn
	f.mu.Unlock()
	if fn != nil {
		return fn(ctx, req, cb)
	}
	if cb.OnThreadReady != nil {
		_ = cb.OnThreadReady("thr-fake-1", "0.177.1", req.Model)
	}
	if cb.OnTextDelta != nil {
		_ = cb.OnTextDelta("ans-1", "波西米亚已就绪。")
	}
	return nil
}

func (f *fakeCodexRuntime) lastRequest() codex.TurnRequest {
	f.mu.Lock()
	defer f.mu.Unlock()
	if len(f.requests) == 0 {
		return codex.TurnRequest{}
	}
	return f.requests[len(f.requests)-1]
}

type fakeDashScope struct {
	mu       sync.Mutex
	embedded int
	reranks  int
	broken   bool
}

// ServeHTTP plays 百炼: vectors that point at a passage by its words, and a reranker that prefers card styles.
func (m *fakeDashScope) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if r.Header.Get("Authorization") != "Bearer FAKE_DASHSCOPE_KEY" {
		http.Error(w, `{"code":"InvalidApiKey"}`, 401)
		return
	}
	m.mu.Lock()
	broken := m.broken
	m.mu.Unlock()
	if broken {
		http.Error(w, `{"code":"Throttling"}`, 429)
		return
	}
	var body map[string]any
	data, _ := io.ReadAll(r.Body)
	_ = json.Unmarshal(data, &body)
	vector := func(text string) []float64 {
		return []float64{float64(strings.Count(text, "卡片样式")), float64(strings.Count(text, "内网")), float64(strings.Count(text, "配对码")), 0.5}
	}
	switch r.URL.Path {
	case "/compatible-mode/v1/embeddings":
		inputs, _ := body["input"].([]any)
		m.mu.Lock()
		m.embedded += len(inputs)
		m.mu.Unlock()
		items := []map[string]any{}
		for index, input := range inputs {
			text, _ := input.(string)
			items = append(items, map[string]any{"index": index, "embedding": vector(text)})
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"data": items})
	case "/api/v1/services/rerank/text-rerank/text-rerank":
		input, _ := body["input"].(map[string]any)
		documents, _ := input["documents"].([]any)
		m.mu.Lock()
		m.reranks++
		m.mu.Unlock()
		results := []map[string]any{}
		for index, document := range documents {
			text, _ := document.(string)
			results = append(results, map[string]any{"index": index, "relevance_score": 0.05 + float64(strings.Count(text, "卡片样式"))/10})
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"output": map[string]any{"results": results}})
	default:
		http.NotFound(w, r)
	}
}

func readEvents(t *testing.T, body string) map[string][]string {
	t.Helper()
	events := map[string][]string{}
	scanner := bufio.NewScanner(strings.NewReader(body))
	name := ""
	for scanner.Scan() {
		line := scanner.Text()
		if value, ok := strings.CutPrefix(line, "event: "); ok {
			name = value
		}
		if value, ok := strings.CutPrefix(line, "data: "); ok {
			events[name] = append(events[name], value)
		}
	}
	return events
}

func TestAssistantConfiguresLocalCodexAndOptionalBailianAndStreamsCodingAgentTrace(t *testing.T) {
	f := newAPIFixture(t)
	f.samples(t)
	rt := &fakeCodexRuntime{probe: defaultFakeProbe()}
	search := &fakeDashScope{}
	dashscope := httptest.NewServer(search)
	t.Cleanup(dashscope.Close)
	f.backend.options.Codex = rt
	f.backend.options.DashScopeURL = dashscope.URL

	// Before connecting, status advertises engine=codex, copy-paste prompt, and CLI command.
	var status api.AssistantStatus
	if err := json.Unmarshal(f.request(t, "GET", "/api/v1/assistant", "read", "", 200).Body.Bytes(), &status); err != nil || status.Configured || status.Engine != "codex" || status.DashScopeKey || !strings.Contains(status.Problem, "Codex") || !strings.Contains(status.Codex.ConnectPrompt, "assistant connect") || !strings.Contains(status.Codex.ConnectCommand, "assistant connect") {
		t.Fatalf("first status=%+v %v", status, err)
	}
	ask := func(question string) *httptest.ResponseRecorder {
		r := httptest.NewRequest("POST", "http://127.0.0.1:7444/api/v1/assistant/chat", strings.NewReader(`{"messages":[{"role":"user","text":"`+question+`"}],"page":{"path":"#/boards/main","title":"面板"}}`))
		r.RemoteAddr = "192.0.2.5:1234"
		r.Header.Set("Authorization", "Bearer fake-read")
		w := httptest.NewRecorder()
		f.server.ServeHTTP(w, r)
		return w
	}
	if refused := ask("hi"); !strings.Contains(refused.Body.String(), "event: error") || !strings.Contains(refused.Body.String(), "Codex") {
		t.Fatal(refused.Body.String())
	}
	// Configuration requires config scope; broken Bailian key saves nothing.
	f.request(t, "PUT", "/api/v1/assistant", "read", `{"action":"auto_detect"}`, 403)
	if bad := f.request(t, "PUT", "/api/v1/assistant", "config", `{"dashscopeKey":"FAKE_WRONG"}`, 400); !strings.Contains(bad.Body.String(), "百炼") {
		t.Fatal(bad.Body.String())
	}
	if f.vault.values[config.DashScopeKeyRef] != nil {
		t.Fatal("a failed check saved a key")
	}

	// Auto-detect binds local Codex CLI immediately without needing Bailian.
	var codexOnly api.AssistantStatus
	if err := json.Unmarshal(f.request(t, "PUT", "/api/v1/assistant", "config", `{"action":"auto_detect"}`, 200).Body.Bytes(), &codexOnly); err != nil || !codexOnly.Configured || !codexOnly.Codex.Connected || !codexOnly.Codex.LoggedIn || codexOnly.DashScopeKey || codexOnly.Model != "gpt-5.3-codex" || len(codexOnly.ModelCatalog) != 2 {
		t.Fatalf("codex-only status=%+v %v", codexOnly, err)
	}

	// Optional Bailian can be added later and validated.
	if err := json.Unmarshal(f.request(t, "PUT", "/api/v1/assistant", "config", `{"model":"gpt-6.3-astra","reasoningEffort":"high","dashscopeKey":"FAKE_DASHSCOPE_KEY","region":"singapore"}`, 200).Body.Bytes(), &status); err != nil || !status.Configured || status.Model != "gpt-6.3-astra" || status.Codex.ReasoningEffort != "high" || status.Region != "singapore" || !status.DashScopeKey {
		t.Fatalf("configured status=%+v %v", status, err)
	}
	saved := string(f.files.MapFS["settings.yaml"].Data)
	if string(f.vault.values[config.DashScopeKeyRef]) != "FAKE_DASHSCOPE_KEY" || !strings.Contains(saved, "connected: true") || !strings.Contains(saved, "model: gpt-6.3-astra") || !strings.Contains(saved, "region: singapore") {
		t.Fatalf("saved settings=%s vault=%v", saved, f.vault.values)
	}
	for _, leak := range []string{saved, f.logs.String(), f.request(t, "GET", "/api/v1/assistant", "read", "", 200).Body.String()} {
		if strings.Contains(leak, "FAKE_DASHSCOPE_KEY") {
			t.Fatal("an API key left the secret store")
		}
	}

	// Stream a full Coding Agent turn with plan, reasoning, commentary, shell command, dynamic tools, widgets, and usage.
	var listRes, helpRes, widgetRes codex.DynamicToolResult
	rt.onTurn = func(ctx context.Context, req codex.TurnRequest, cb codex.Callbacks) error {
		_ = cb.OnThreadReady("thr-101", "0.177.1", req.Model)
		_ = cb.OnPlan(codex.PlanEvent{Explanation: "Inspect processes and guides", Steps: []codex.PlanStep{{Step: "Inspect services", Status: "inProgress"}}})
		_ = cb.OnReasoning("rs-1", "Checking local service status and guides.", "", "running")
		_ = cb.OnReasoning("rs-1", "", "Checking local service status and guides.", "done")
		_ = cb.OnCommentary("cm-1", "我先查一下本机进程和监控状态。", "", "done")
		code := 0
		_ = cb.OnCommand(codex.CommandEvent{ID: "cmd-1", Command: "Get-Process", DisplayCommand: "Get-Process", ActionKind: "shell", OutputDelta: "PID 1234 web.exe\n", State: "running"})
		_ = cb.OnCommand(codex.CommandEvent{ID: "cmd-1", Command: "Get-Process", DisplayCommand: "Get-Process", ActionKind: "shell", Output: "PID 1234 web.exe\n", ExitCode: &code, DurationMs: 85, State: "done"})
		listRes = cb.OnDynamicToolCall(ctx, "c-list", "list_monitors", json.RawMessage(`{}`))
		helpRes = cb.OnDynamicToolCall(ctx, "c-help", "search_help", json.RawMessage(`{"q":"卡片样式"}`))
		widgetRes = cb.OnDynamicToolCall(ctx, "c-widget", "render_ui_widget", json.RawMessage(`{"kind":"processes","title":"本机实时进程","data":{"processes":[{"pid":1234,"name":"web.exe","ports":[8080],"cpu":1.5,"memoryBytes":41943040}]}}`))
		_ = cb.OnTokenUsage(codex.TokenUsage{InputTokens: 1000, OutputTokens: 200, TotalTokens: 1200, ContextWindow: 200000})
		_ = cb.OnTextDelta("ans-1", "web 正常运行。")
		_ = cb.OnTextDelta("ans-1", "卡片有六种样式。")
		return nil
	}

	w := ask("web 现在怎么样？卡片样式有哪些？")
	if w.Code != 200 || !strings.HasPrefix(w.Header().Get("Content-Type"), "text/event-stream") {
		t.Fatalf("status=%d body=%s", w.Code, w.Body.String())
	}
	events := readEvents(t, w.Body.String())
	text := strings.Join(events["text"], "")
	if !strings.Contains(text, "web 正常运行") || !strings.Contains(text, "卡片有六种样式") || len(events["done"]) != 1 {
		t.Fatalf("events=%v", events)
	}
	for _, ev := range []string{"meta", "plan", "reasoning", "commentary", "command", "tool", "widget", "usage"} {
		if len(events[ev]) == 0 {
			t.Fatalf("missing SSE event %q in %v", ev, events)
		}
	}
	widgets := strings.Join(events["widget"], "\n")
	if !strings.Contains(widgets, `"kind":"services"`) || !strings.Contains(widgets, `"kind":"processes"`) {
		t.Fatalf("widgets=%s", widgets)
	}
	if !listRes.Success || !strings.Contains(listRes.Output, `"id":"web"`) || !helpRes.Success || !strings.Contains(helpRes.Output, "卡片样式") || !widgetRes.Success {
		t.Fatalf("tool results list=%+v help=%+v widget=%+v", listRes, helpRes, widgetRes)
	}

	req := rt.lastRequest()
	if req.Model != "gpt-6.3-astra" || req.ReasoningEffort != "high" || !strings.Contains(req.DeveloperInstructions, "波西米亚") {
		t.Fatalf("turn request=%+v", req)
	}
	for _, known := range []string{"用户正在看：面板", "#/boards/main", "现在的情况", "web｜"} {
		if !strings.Contains(req.DeveloperInstructions, known) {
			t.Fatalf("instructions lack %q", known)
		}
	}
	// Offered dynamic tools now include add_monitor and render_ui_widget, while excluding put_config/configure_assistant.
	offeredNames := map[string]bool{}
	for _, dt := range req.DynamicTools {
		offeredNames[dt.Name] = true
	}
	for _, offered := range []string{"add_monitor", "edit_monitor", "update_board", "remove_monitor", "list_alerts", "render_ui_widget", "open_page", "search_help", "lgmon_list_tools", "lgmon_call"} {
		if !offeredNames[offered] {
			t.Fatalf("assistant was not offered %s", offered)
		}
	}
	for _, forbidden := range []string{"put_config", "configure_assistant", "start_here"} {
		if offeredNames[forbidden] {
			t.Fatalf("assistant was offered %s", forbidden)
		}
	}

	// Bailian index is reused across searches and falls back to keywords when unavailable.
	search.mu.Lock()
	embedded, reranks := search.embedded, search.reranks
	search.mu.Unlock()
	if embedded < 50 || reranks < 2 {
		t.Fatalf("embedded=%d reranks=%d", embedded, reranks)
	}
	hits, note, err := f.backend.searchHelp(context.Background(), f.manager.Snapshot(), "内网共享怎么申请")
	if err != nil || note != "" || len(hits) == 0 {
		t.Fatalf("hits=%v note=%q err=%v", hits, note, err)
	}
	search.mu.Lock()
	again := search.embedded - embedded
	search.broken = true
	search.mu.Unlock()
	if again != 1 {
		t.Fatalf("the index was rebuilt: %d new embeddings", again)
	}
	hits, note, err = f.backend.searchHelp(context.Background(), f.manager.Snapshot(), "内网共享 配对码")
	if err != nil || !strings.Contains(note, "关键词") || len(hits) == 0 || !strings.Contains(hits[0].Text+hits[0].Section, "配对码") {
		t.Fatalf("fallback hits=%v note=%q err=%v", hits, note, err)
	}

	// Clear optional DashScope key and disconnect Codex cleanly.
	var cleared api.AssistantStatus
	if err := json.Unmarshal(f.request(t, "PUT", "/api/v1/assistant", "config", `{"action":"clear_dashscope"}`, 200).Body.Bytes(), &cleared); err != nil || cleared.DashScopeKey || !cleared.Configured {
		t.Fatalf("after clear_dashscope: %+v %v", cleared, err)
	}
	var disconnected api.AssistantStatus
	if err := json.Unmarshal(f.request(t, "PUT", "/api/v1/assistant", "config", `{"action":"disconnect"}`, 200).Body.Bytes(), &disconnected); err != nil || disconnected.Configured || disconnected.Codex.Connected {
		t.Fatalf("after disconnect: %+v %v", disconnected, err)
	}
	f.request(t, "POST", "/api/v1/assistant/chat", "read", `{"messages":[{"role":"assistant","text":"只有助手"}]}`, 400)
}

// streamChat asks 波西米亚 through a real HTTP connection and answers each confirmation card with decide.
func streamChat(t *testing.T, base, token, question string, decide func(card map[string]any) bool) map[string][]string {
	t.Helper()
	body := `{"messages":[{"role":"user","text":"` + question + `"}]}`
	request, _ := http.NewRequest("POST", base+"/api/v1/assistant/chat", strings.NewReader(body))
	request.Header.Set("Authorization", "Bearer "+token)
	request.Header.Set("Content-Type", "application/json")
	response, err := http.DefaultClient.Do(request)
	if err != nil {
		t.Fatal(err)
	}
	defer response.Body.Close()
	events := map[string][]string{}
	scanner := bufio.NewScanner(response.Body)
	name := ""
	for scanner.Scan() {
		line := scanner.Text()
		if value, ok := strings.CutPrefix(line, "event: "); ok {
			name = value
		}
		value, ok := strings.CutPrefix(line, "data: ")
		if !ok {
			continue
		}
		events[name] = append(events[name], value)
		if name != "confirm" {
			continue
		}
		var card map[string]any
		_ = json.Unmarshal([]byte(value), &card)
		answer, _ := json.Marshal(map[string]any{"id": card["id"], "approve": decide(card)})
		decision, _ := http.NewRequest("POST", base+"/api/v1/assistant/confirm", strings.NewReader(string(answer)))
		decision.Header.Set("Authorization", "Bearer "+token)
		decision.Header.Set("Content-Type", "application/json")
		reply, err := http.DefaultClient.Do(decision)
		if err != nil || reply.StatusCode != 200 {
			t.Fatalf("decision status=%v err=%v", reply, err)
		}
		reply.Body.Close()
	}
	return events
}

func TestAssistantChangesExistingServicesAndApprovesDestructiveAndCodexActions(t *testing.T) {
	f := newAPIFixture(t)
	f.samples(t)
	rt := &fakeCodexRuntime{probe: defaultFakeProbe()}
	f.backend.options.Codex = rt
	f.request(t, "PUT", "/api/v1/assistant", "config", `{"action":"auto_detect"}`, 200)
	server := httptest.NewServer(f.server)
	t.Cleanup(server.Close)

	var lastToolRes codex.DynamicToolResult
	var lastApproval codex.ApprovalResponse

	// 1. A rename runs straight away with the page's own permission and leaves a change + receipt widget.
	rt.onTurn = func(ctx context.Context, req codex.TurnRequest, cb codex.Callbacks) error {
		lastToolRes = cb.OnDynamicToolCall(ctx, "c-rename", "edit_monitor", json.RawMessage(`{"id":"web","name":"官网"}`))
		_ = cb.OnTextDelta("ans-1", "已改名。")
		return nil
	}
	events := streamChat(t, server.URL, "fake-config", "把 web 改名叫官网", func(map[string]any) bool { t.Fatal("a rename asked for confirmation"); return false })
	if len(events["change"]) != 1 || !strings.Contains(events["change"][0], "官网") || !strings.Contains(events["change"][0], "#/monitors/web") || len(events["done"]) != 1 {
		t.Fatalf("rename events=%v", events)
	}
	if name := f.manager.Snapshot().Targets[0].Name; name != "官网" {
		t.Fatalf("target name=%q", name)
	}
	// 2. The same rename from a read-only page is refused by the API.
	events = streamChat(t, server.URL, "fake-read", "把 web 改名叫官网", func(map[string]any) bool { return true })
	if len(events["change"]) != 0 || lastToolRes.Success || !strings.Contains(lastToolRes.Output, "insufficient_scope") {
		t.Fatalf("read-only rename events=%v result=%+v", events, lastToolRes)
	}

	// 3. Codex interactive command approval waits for the person (and forwards scope).
	rt.onTurn = func(ctx context.Context, req codex.TurnRequest, cb codex.Callbacks) error {
		lastApproval = cb.OnApproval(ctx, codex.ApprovalRequest{
			Kind:    "command",
			CallID:  "cmd-approve-1",
			Command: "Get-NetTCPConnection -State Listen",
			Cwd:     `D:\work`,
			Reason:  "检查监听端口",
		})
		_ = cb.OnTextDelta("ans-1", "端口检查完成。")
		return nil
	}
	var cmdCard map[string]any
	events = streamChat(t, server.URL, "fake-config", "查监听端口", func(value map[string]any) bool { cmdCard = value; return true })
	if cmdCard == nil || cmdCard["kind"] != "command" || !lastApproval.Approved || len(events["confirmed"]) != 1 {
		t.Fatalf("command approval card=%v resp=%+v events=%v", cmdCard, lastApproval, events)
	}

	// 4. Deleting waits for the person: declined, nothing happens and Codex is told so.
	rt.onTurn = func(ctx context.Context, req codex.TurnRequest, cb codex.Callbacks) error {
		lastToolRes = cb.OnDynamicToolCall(ctx, "c-remove", "remove_monitor", json.RawMessage(`{"id":"web"}`))
		_ = cb.OnTextDelta("ans-1", "已按你的要求取消删除。")
		return nil
	}
	var card map[string]any
	events = streamChat(t, server.URL, "fake-config", "删掉官网", func(value map[string]any) bool { card = value; return false })
	if card == nil || card["label"] != "删除服务" || card["subject"] != "官网" || !strings.Contains(card["consequence"].(string), "告警规则") {
		t.Fatalf("confirmation card=%v", card)
	}
	if len(f.manager.Snapshot().Targets) == 0 || len(events["change"]) != 0 || !strings.Contains(lastToolRes.Output, "用户没有同意") {
		t.Fatalf("declined delete ran: events=%v res=%+v", events, lastToolRes)
	}
	// 5. Approved, it runs through the same API an agent would use.
	events = streamChat(t, server.URL, "fake-config", "删掉官网", func(map[string]any) bool { return true })
	for _, target := range f.manager.Snapshot().Targets {
		if target.ID == "web" {
			t.Fatalf("approved delete did not run: events=%v", events)
		}
	}
	if len(events["change"]) != 1 || strings.Contains(events["change"][0], "#/monitors/web") {
		t.Fatalf("delete change=%v", events["change"])
	}
	// 6. An answer for a step nobody is waiting on is refused.
	f.request(t, "POST", "/api/v1/assistant/confirm", "config", `{"id":"fake-step","approve":true}`, 404)
	// 7. Tool calls from 波西米亚 do not count as an external MCP agent connecting.
	var guide api.Guide
	if err := json.Unmarshal(f.request(t, "GET", "/api/v1/guide", "read", "", 200).Body.Bytes(), &guide); err != nil || guide.State.AgentSeenAt != 0 {
		t.Fatalf("assistant counted as an agent: %+v %v", guide.State, err)
	}
}

func TestHelpChunksCoverTheGuidesBySection(t *testing.T) {
	chunks, err := helpChunks()
	if err != nil {
		t.Fatal(err)
	}
	documents := map[string]bool{}
	for _, chunk := range chunks {
		documents[chunk.Doc] = true
		if utf8.RuneCountInString(chunk.Text) > helpChunkRunes+10 || strings.TrimSpace(chunk.Text) == "" {
			t.Fatalf("chunk size %d in %s / %s", utf8.RuneCountInString(chunk.Text), chunk.Doc, chunk.Title)
		}
	}
	for _, name := range []string{"网页使用说明", "内网共享", "Agent 指南", "MCP 工具", "告警规则"} {
		if !documents[name] {
			t.Fatalf("guide %s missing from %v", name, documents)
		}
	}
	if len(chunks) < 100 {
		t.Fatalf("only %d passages", len(chunks))
	}
}

func TestGuidesChunkTheSameFromAWindowsCheckout(t *testing.T) {
	data, err := fs.ReadFile(docs.Guides, "web-panel.md")
	if err != nil {
		t.Fatal(err)
	}
	lf := strings.ReplaceAll(string(data), "\r\n", "\n")
	want := chunkGuide("网页使用说明", []byte(lf))
	got := chunkGuide("网页使用说明", []byte(strings.ReplaceAll(lf, "\n", "\r\n")))
	if len(want) < 2 || !slices.Equal(got, want) {
		t.Fatalf("CRLF guide gave %d passages, LF gave %d", len(got), len(want))
	}
}

func TestAssistantLibraryCoversServicesAndOnlyChosenDocuments(t *testing.T) {
	f := newAPIFixture(t)
	f.samples(t)
	search := &fakeDashScope{}
	dashscope := httptest.NewServer(search)
	t.Cleanup(dashscope.Close)
	f.backend.options.DashScopeURL = dashscope.URL
	f.vault.values[config.DashScopeKeyRef] = []byte("FAKE_DASHSCOPE_KEY")
	f.request(t, "PUT", "/api/v1/monitors/web", "config", `{"description":"客服专用的梧桐台系统"}`, 200)
	f.request(t, "PUT", "/api/v1/monitors/web/doc", "config", `{"markdown":"# web\n\n## 部署\n\n部署在 D 盘的虚构目录，内网共享给客服用，这一段写得足够长以便成为一个单独的段落，再补几句话让它超过四十个字。\n\n## 排障\n\n先看虚构日志，再核对配对码，这一段也写得足够长以便成为一个单独的段落，同样补几句话让它超过四十个字。"}`, 200)
	cfg := f.manager.Snapshot()
	hits, _, err := f.backend.searchHelp(context.Background(), cfg, "梧桐台")
	if err != nil || len(hits) == 0 || !slices.ContainsFunc(hits, func(hit helpHit) bool { return hit.Service == "web" && hit.Doc == "服务资料" }) {
		t.Fatalf("service card not found: %+v %v", hits, err)
	}
	state := f.backend.knowledgeState(context.Background(), cfg)
	if state.Asked || state.Services == 0 || state.ServicesIndexed != state.Services || len(state.Docs) != 1 || state.Docs[0].Vectorize || state.Docs[0].Indexed != 0 || state.Docs[0].Passages != 2 {
		t.Fatalf("before choosing: %+v", state)
	}
	// Until its owner agrees, a document is found by keywords alone and none of it is embedded.
	if hits, _, _ := f.backend.searchHelp(context.Background(), cfg, "虚构日志 配对码"); !slices.ContainsFunc(hits, func(hit helpHit) bool { return strings.Contains(hit.Doc, "服务文档") }) {
		t.Fatalf("document not found by keywords: %+v", hits)
	}
	f.request(t, "PUT", "/api/v1/assistant/knowledge", "read", `{"all":true}`, 403)
	f.request(t, "PUT", "/api/v1/assistant/knowledge", "config", `{"docs":{"nobody":true}}`, 400)
	chosen := decodeAs[api.AssistantKnowledge](t, f.request(t, "PUT", "/api/v1/assistant/knowledge", "config", `{"docs":{"web":true}}`, 200).Body.Bytes())
	f.backend.background.Wait()
	state = f.backend.knowledgeState(context.Background(), f.manager.Snapshot())
	if !chosen.Asked || !state.Docs[0].Vectorize || state.Docs[0].Indexed != 2 {
		t.Fatalf("after choosing: %+v / %+v", chosen, state)
	}
	// Editing one section embeds that passage only and drops the old one.
	search.mu.Lock()
	before := search.embedded
	search.mu.Unlock()
	f.backend.help.mu.Lock()
	vectors := len(f.backend.help.vectors)
	f.backend.help.mu.Unlock()
	f.request(t, "PUT", "/api/v1/monitors/web/doc", "config", `{"markdown":"# web\n\n## 部署\n\n部署在 D 盘的虚构目录，内网共享给客服用，这一段写得足够长以便成为一个单独的段落，再补几句话让它超过四十个字。\n\n## 排障\n\n改过的排障步骤：先重启虚构服务，再看日志，这一段也写得足够长以便成为一个单独的段落，同样补几句话让它超过四十个字。"}`, 200)
	if _, _, err := f.backend.searchHelp(context.Background(), f.manager.Snapshot(), "重启虚构服务"); err != nil {
		t.Fatal(err)
	}
	search.mu.Lock()
	added := search.embedded - before
	search.mu.Unlock()
	f.backend.help.mu.Lock()
	after := len(f.backend.help.vectors)
	f.backend.help.mu.Unlock()
	if added != 2 || after != vectors {
		t.Fatalf("edit embedded %d (want the changed passage and the question) and vectors %d -> %d", added, vectors, after)
	}
	// Taking the document out again removes its vectors.
	f.request(t, "PUT", "/api/v1/assistant/knowledge", "config", `{"all":false}`, 200)
	f.backend.background.Wait()
	if state := f.backend.knowledgeState(context.Background(), f.manager.Snapshot()); state.Docs[0].Vectorize || state.Docs[0].Indexed != 0 {
		t.Fatalf("after removing: %+v", state)
	}
	f.backend.help.mu.Lock()
	removed := len(f.backend.help.vectors)
	f.backend.help.mu.Unlock()
	if removed != vectors-2 {
		t.Fatalf("vectors after removing the document: %d want %d", removed, vectors-2)
	}
}

func TestAssistantBlocksLANGuestFromRunningLocalCodex(t *testing.T) {
	f := newAPIFixture(t)
	f.samples(t)
	rt := &fakeCodexRuntime{probe: defaultFakeProbe()}
	f.backend.options.Codex = rt
	f.request(t, "PUT", "/api/v1/assistant", "config", `{"action":"auto_detect"}`, 200)
	// Enable LAN guest read-only web access in settings.yaml.
	raw := string(f.files.MapFS["settings.yaml"].Data) + "\nlan:\n  web: true\n"
	f.files.MapFS["settings.yaml"] = &fstest.MapFile{Data: []byte(raw)}
	if err := f.manager.Reload(); err != nil {
		t.Fatal(err)
	}

	// A remote LAN guest with a real guest session token cannot run the owner's local Codex CLI,
	// control local browser tabs, run arbitrary SQL, or inspect local host explore data — even when webBoards is empty.
	f.auth.SetLANWeb(true)
	sessionReq := httptest.NewRequest("GET", "http://10.0.0.5:7444/", nil)
	sessionReq.RemoteAddr = "10.0.0.99:55555"
	guestToken, _, isGuest, err := f.auth.WebSession(sessionReq)
	if err != nil || guestToken == "" || !isGuest {
		t.Fatalf("failed to obtain LAN guest session: token=%q guest=%v err=%v", guestToken, isGuest, err)
	}
	guestPost := func(path, body string) *httptest.ResponseRecorder {
		r := httptest.NewRequest("POST", "http://10.0.0.5:7444"+path, strings.NewReader(body))
		r.RemoteAddr = "10.0.0.99:55555"
		r.Header.Set("Authorization", "Bearer "+guestToken)
		w := httptest.NewRecorder()
		f.server.ServeHTTP(w, r)
		return w
	}
	w := guestPost("/api/v1/assistant/chat", `{"messages":[{"role":"user","text":"列出所有进程"}],"sandbox":"danger-full-access","approvalPolicy":"never"}`)
	if w.Code != 403 || !strings.Contains(w.Body.String(), "guest_codex_forbidden") {
		t.Fatalf("expected 403 guest_codex_forbidden for authenticated LAN guest, got status=%d body=%s", w.Code, w.Body.String())
	}
	if len(rt.requests) != 0 {
		t.Fatalf("local Codex was invoked by a LAN guest: %d calls", len(rt.requests))
	}
	if revealRes := guestPost("/api/v1/pages/reveal", `{"hash":"#/boards/main","reuse":false}`); revealRes.Code != 403 {
		t.Fatalf("expected 403 for LAN guest pages/reveal, got status=%d body=%s", revealRes.Code, revealRes.Body.String())
	}
	if sqlRes := guestPost("/api/v1/query", `{"sql":"SELECT 1"}`); sqlRes.Code != 403 {
		t.Fatalf("expected 403 for LAN guest SQL query, got status=%d body=%s", sqlRes.Code, sqlRes.Body.String())
	}
	if confirmRes := guestPost("/api/v1/assistant/confirm", `{"id":"fake-step","approve":true}`); confirmRes.Code != 403 {
		t.Fatalf("expected 403 for LAN guest assistant/confirm, got status=%d body=%s", confirmRes.Code, confirmRes.Body.String())
	}
}

func TestAssistantToolStatsAndMetaUnwrap(t *testing.T) {
	if got := summarizeToolStat("get_target_history", `{"probes":[1,2,3],"processes":[1,2,3,4,5,6]}`); got != "3 条探测" {
		t.Fatalf("get_target_history probes stat = %q, want %q", got, "3 条探测")
	}
	if got := summarizeToolStat("get_target_history", `{"processes":[1,2,3,4,5,6]}`); got != "6 条采样" {
		t.Fatalf("get_target_history process samples stat = %q, want %q", got, "6 条采样")
	}
	if got := assistantLabel("list_archives"); got != "看历史归档" {
		t.Fatalf("list_archives label = %q, want 看历史归档", got)
	}
	if sub, _ := assistantSubject("get_target_history", map[string]any{"target": "worker-1"}, map[string]string{"worker-1": "Worker 容器"}, nil); sub != "Worker 容器" {
		t.Fatalf("get_target_history subject = %q, want Worker 容器", sub)
	}

	// Verify lgmon_call unwraps directly to the inner tool so only ONE tool trace event is emitted.
	f := newAPIFixture(t)
	var emitted []string
	turn := &assistantTurn{
		backend: f.backend,
		tools: []assistantTool{
			{
				name: "list_archives", label: assistantLabel("list_archives"), readOnly: true,
				run: func(context.Context, *config.Config, map[string]any) (any, error) {
					return map[string]any{"archives": []string{"2026-12-11", "2026-12-12"}}, nil
				},
			},
			{
				name: "lgmon_call", label: assistantLabel("lgmon_call"), readOnly: false, direct: true,
			},
		},
		emit: func(event string, data any) error {
			if event == "tool" {
				if m, ok := data.(map[string]any); ok && m["state"] == "done" {
					emitted = append(emitted, text(m, "id")+":"+text(m, "name")+":"+text(m, "stat"))
				}
			}
			return nil
		},
	}
	out, failed := turn.callByName(context.Background(), "call-77", "lgmon_call", json.RawMessage(`{"tool":"list_archives","arguments":{}}`))
	if failed || !strings.Contains(out, "2026-12-11") {
		t.Fatalf("unexpected lgmon_call result: failed=%v out=%s", failed, out)
	}
	if len(emitted) != 1 || emitted[0] != "call-77:list_archives:2 个归档" {
		t.Fatalf("expected single unwrapped tool event, got %v", emitted)
	}
}

func TestAssistantPageContextAndMultiTurnInjection(t *testing.T) {
	monitors := map[string]string{"web-1": "主站入口"}
	boards := map[string]string{"home": "LFen-Home-Service"}

	cases := []struct {
		page *api.AssistantPage
		want string
	}{
		{
			page: &api.AssistantPage{Path: "#/boards/home"},
			want: "面板「LFen-Home-Service」（id home）（#/boards/home）",
		},
		{
			page: &api.AssistantPage{Path: "#/monitors/web-1"},
			want: "服务「主站入口」（id web-1）的详情页（#/monitors/web-1）",
		},
		{
			page: &api.AssistantPage{Path: "#/cloud/dev-2/boards/b-1", Title: "远端面板 · EchoLoop"},
			want: "远端面板 · EchoLoop（#/cloud/dev-2/boards/b-1）",
		},
		{
			page: &api.AssistantPage{Path: "#/alerts/a-9/diagnostics"},
			want: "告警「a-9」的诊断页（#/alerts/a-9/diagnostics）",
		},
		{
			page: &api.AssistantPage{Path: "#/settings/assistant"},
			want: "设置 → 波西米亚（#/settings/assistant）",
		},
	}
	for _, tc := range cases {
		if got := describePage(tc.page, monitors, boards); got != tc.want {
			t.Fatalf("describePage(%+v) = %q, want %q", tc.page, got, tc.want)
		}
	}

	if got := pageTurnContext(&api.AssistantPage{Path: "#/assistant"}, monitors, boards); got != "" {
		t.Fatalf("pageTurnContext for assistant page should be empty, got %q", got)
	}
	ctxNote := pageTurnContext(&api.AssistantPage{
		Path:    "#/boards/home",
		Summary: "共 22 项，异常 2 项：Worker 容器",
	}, monitors, boards)
	if !strings.Contains(ctxNote, "LFen-Home-Service") || !strings.Contains(ctxNote, "Worker 容器") {
		t.Fatalf("unexpected pageTurnContext: %q", ctxNote)
	}

	// Verify resumed Codex thread receives live page context in Prompt and page.Summary in DeveloperInstructions.
	f := newAPIFixture(t)
	f.samples(t)
	rt := &fakeCodexRuntime{probe: defaultFakeProbe()}
	f.backend.options.Codex = rt
	f.request(t, "PUT", "/api/v1/assistant", "config", `{"action":"auto_detect"}`, 200)

	body := `{"threadId":"thr-existing","messages":[{"role":"user","text":"帮我优化当前页面"}],"page":{"path":"#/boards/main","title":"面板 · 主面板","summary":"主面板共 3 项，1 项异常"}}`
	r := httptest.NewRequest("POST", "http://127.0.0.1:7444/api/v1/assistant/chat", strings.NewReader(body))
	r.RemoteAddr = "127.0.0.1:12345"
	r.Header.Set("Authorization", "Bearer fake-config")
	w := httptest.NewRecorder()
	f.server.ServeHTTP(w, r)
	if w.Code != 200 || !strings.Contains(w.Body.String(), "event: done") {
		t.Fatalf("expected 200 + done event, got status=%d body=%s", w.Code, w.Body.String())
	}
	if len(rt.requests) != 1 {
		t.Fatalf("expected 1 Codex call, got %d", len(rt.requests))
	}
	req := rt.requests[0]
	if !strings.Contains(req.DeveloperInstructions, "当前页可见内容：主面板共 3 项，1 项异常") {
		t.Fatalf("DeveloperInstructions missing page summary: %s", req.DeveloperInstructions)
	}
	if !strings.Contains(req.Prompt, "当前页面上下文") || !strings.Contains(req.Prompt, "主面板共 3 项，1 项异常") {
		t.Fatalf("resumed turn Prompt missing live page context: %s", req.Prompt)
	}
}
