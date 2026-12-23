// Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor

package app

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/LFenX/lg-monitor/internal/api"
	"github.com/LFenX/lg-monitor/internal/codex"
	"github.com/LFenX/lg-monitor/internal/config"
	"github.com/LFenX/lg-monitor/internal/notify"
)

const (
	// assistantResultLimit keeps a single dynamic tool output from overflowing context.
	assistantResultLimit = 48 * 1024
	assistantName        = "波西米亚"
	codexProbeCacheTTL   = 5 * time.Minute
)

// directCodexTools lists the high-frequency lgmon tools exposed directly as Codex dynamicTools.
// Remaining specialized MCP tools stay reachable via lgmon_list_tools + lgmon_call to keep prompt size lean.
var directCodexTools = map[string]bool{
	"explore": true, "list_processes": true, "test_target_match": true,
	"list_boards": true, "get_board": true, "create_board": true, "update_board": true, "delete_board": true,
	"add_monitor": true, "list_monitors": true, "get_monitor": true, "edit_monitor": true, "remove_monitor": true,
	"get_monitor_doc": true, "put_monitor_doc": true,
	"list_devices": true, "get_device_alerts": true, "put_device_alerts": true,
	"list_alerts": true, "get_alert_diagnostics": true, "ack_alert": true, "silence": true, "delete_silence": true,
	"get_target_history": true, "get_metrics_history": true, "get_schema": true, "query_sql": true,
	"list_collectors": true, "list_dashboards": true, "create_dashboard": true, "put_dashboard": true,
	"list_service_operations": true, "restart_service": true,
}

type codexProbeInFlight struct {
	done   chan struct{}
	result codex.ProbeResult
}

type codexProbeCache struct {
	mu       sync.Mutex
	key      string
	at       time.Time
	result   codex.ProbeResult
	inFlight map[string]*codexProbeInFlight
}

// Close releases background runtime resources such as pooled warm Codex app-server sessions.
func (b *APIBackend) Close() {
	if b == nil || b.options.Codex == nil {
		return
	}
	if closer, ok := b.options.Codex.(interface{ Close() }); ok {
		closer.Close()
	}
}

func (b *APIBackend) secret(ctx context.Context, names ...string) string {
	for _, name := range names {
		value, err := b.options.Secrets.Get(ctx, name)
		key := strings.TrimSpace(string(value))
		clear(value)
		if err == nil && key != "" {
			return key
		}
	}
	return ""
}

func (b *APIBackend) clearSecret(ctx context.Context, names ...string) error {
	type deleter interface {
		Delete(context.Context, string) error
	}
	for _, name := range names {
		if d, ok := b.options.Secrets.(deleter); ok {
			if err := d.Delete(ctx, name); err != nil {
				return err
			}
		} else {
			// Fallback for stores without Delete: overwrite with whitespace so b.secret() reads empty.
			_ = b.options.Secrets.Set(ctx, name, []byte(" "))
		}
	}
	return nil
}

func (b *APIBackend) dashScope(ctx context.Context, settings config.AssistantSettings) (dashScope, error) {
	client := dashScope{
		base:      firstOf(b.options.DashScopeURL, settings.DashScopeURL()),
		key:       b.secret(ctx, config.DashScopeKeyRef, config.QwenKeyRef),
		embedding: settings.EffectiveEmbeddingModel(),
		rerank:    settings.EffectiveRerankModel(),
		client:    &http.Client{Timeout: time.Minute},
	}
	if client.key == "" {
		return client, &api.Fault{Status: 409, Code: "assistant_not_configured", Message: "尚未配置选配的百炼 API Key。"}
	}
	return client, nil
}

func (b *APIBackend) launchConfig(settings config.AssistantSettings) codex.LaunchConfig {
	return codex.LaunchConfig{
		BinaryPath: strings.TrimSpace(settings.CodexPath),
		CodexHome:  strings.TrimSpace(settings.CodexHome),
		WorkDir:    strings.TrimSpace(settings.WorkDir),
		Proxy:      strings.TrimSpace(settings.Proxy),
	}
}

func (b *APIBackend) probeCodexCached(ctx context.Context, settings config.AssistantSettings, force bool) codex.ProbeResult {
	cfg := b.launchConfig(settings)
	cacheKey := cfg.BinaryPath + "|" + cfg.CodexHome + "|" + cfg.WorkDir + "|" + cfg.Proxy
	now := b.options.Now()

	b.codexProbe.mu.Lock()
	hasCached := b.codexProbe.key == cacheKey && !b.codexProbe.at.IsZero()
	if !force && hasCached {
		cached := b.codexProbe.result
		fresh := now.Sub(b.codexProbe.at) < codexProbeCacheTTL
		if fresh {
			b.codexProbe.mu.Unlock()
			return cached
		}
		// Stale-while-revalidate: serve cached status immediately and refresh once in background.
		if b.codexProbe.inFlight == nil {
			b.codexProbe.inFlight = map[string]*codexProbeInFlight{}
		}
		if _, running := b.codexProbe.inFlight[cacheKey]; !running {
			flight := &codexProbeInFlight{done: make(chan struct{})}
			b.codexProbe.inFlight[cacheKey] = flight
			b.background.Add(1)
			go func() {
				defer b.background.Done()
				bgCtx, cancel := context.WithTimeout(context.Background(), 18*time.Second)
				defer cancel()
				b.finishCodexProbe(bgCtx, cacheKey, cfg, flight, true)
			}()
		}
		b.codexProbe.mu.Unlock()
		return cached
	}

	// Singleflight deduplication for synchronous probes (first warm-up or explicit force).
	if b.codexProbe.inFlight == nil {
		b.codexProbe.inFlight = map[string]*codexProbeInFlight{}
	}
	if !force {
		if existing, ok := b.codexProbe.inFlight[cacheKey]; ok {
			b.codexProbe.mu.Unlock()
			select {
			case <-existing.done:
				return existing.result
			case <-ctx.Done():
				return codex.ProbeResult{Problem: ctx.Err().Error()}
			}
		}
	}
	flight := &codexProbeInFlight{done: make(chan struct{})}
	b.codexProbe.inFlight[cacheKey] = flight
	b.codexProbe.mu.Unlock()

	probeCtx, cancel := context.WithTimeout(ctx, 18*time.Second)
	defer cancel()
	return b.finishCodexProbe(probeCtx, cacheKey, cfg, flight, false)
}

func (b *APIBackend) finishCodexProbe(ctx context.Context, cacheKey string, cfg codex.LaunchConfig, flight *codexProbeInFlight, keepHealthyOnTransientErr bool) codex.ProbeResult {
	result, err := b.options.Codex.Probe(ctx, cfg)
	if err != nil {
		result.Problem = err.Error()
	}
	b.codexProbe.mu.Lock()
	if keepHealthyOnTransientErr && !result.Installed && b.codexProbe.key == cacheKey && b.codexProbe.result.Installed && b.codexProbe.result.LoggedIn {
		// Preserve previously healthy cache during a transient SWR probe glitch, bumping timestamp slightly.
		result = b.codexProbe.result
		b.codexProbe.at = b.options.Now().Add(-codexProbeCacheTTL + 45*time.Second)
	} else {
		b.codexProbe.key = cacheKey
		b.codexProbe.at = b.options.Now()
		b.codexProbe.result = result
	}
	if b.codexProbe.inFlight[cacheKey] == flight {
		delete(b.codexProbe.inFlight, cacheKey)
	}
	flight.result = result
	close(flight.done)
	b.codexProbe.mu.Unlock()
	return result
}

func (b *APIBackend) invalidateCodexProbe() {
	b.codexProbe.mu.Lock()
	b.codexProbe.at = time.Time{}
	b.codexProbe.mu.Unlock()
	if b.options.Codex != nil {
		if resetter, ok := b.options.Codex.(interface{ ResetPool() }); ok {
			resetter.ResetPool()
		}
	}
}

func (b *APIBackend) assistantStatus(ctx context.Context, cfg *config.Config) api.AssistantStatus {
	settings := cfg.Settings.Assistant
	probe := b.probeCodexCached(ctx, settings, false)

	models := make([]string, 0, len(probe.Models))
	catalog := make([]api.AssistantModelInfo, 0, len(probe.Models))
	for _, m := range probe.Models {
		models = append(models, m.ID)
		catalog = append(catalog, api.AssistantModelInfo{
			ID:            m.ID,
			DisplayName:   m.DisplayName,
			Description:   m.Description,
			DefaultEffort: m.DefaultEffort,
			Efforts:       m.Efforts,
			IsDefault:     m.IsDefault,
		})
	}
	activeModel := settings.EffectiveModel()
	if activeModel == "" {
		activeModel = probe.DefaultModel
	}
	connected := settings.Connected || settings.CodexPath != "" || settings.CodexHome != ""
	ready := connected && probe.Installed && probe.LoggedIn

	connectCmd := b.assistantConnectCommand()
	codexInfo := api.CodexStatus{
		Connected:       connected,
		Installed:       probe.Installed,
		LoggedIn:        probe.LoggedIn,
		AuthMode:        probe.AuthMode,
		Account:         probe.Account,
		Version:         probe.Version,
		Path:            firstOf(probe.BinaryPath, settings.CodexPath),
		CodexHome:       firstOf(settings.CodexHome, probe.CodexHome),
		WorkDir:         firstOf(settings.WorkDir, codex.DiscoverWorkDir(settings.WorkDir, firstOf(settings.CodexHome, probe.CodexHome))),
		Sandbox:         settings.EffectiveSandbox(),
		ApprovalPolicy:  settings.EffectiveApprovalPolicy(),
		QuestionNotify:  settings.ShouldNotifyQuestion(),
		ReasoningEffort: settings.EffectiveReasoningEffort(),
		Proxy:           settings.Proxy,
		ConnectPrompt:   b.codexConnectPrompt(),
		ConnectCommand:  connectCmd,
		Problem:         probe.Problem,
	}

	status := api.AssistantStatus{
		Name:           assistantName,
		Engine:         "codex",
		Configured:     ready,
		Codex:          codexInfo,
		Model:          activeModel,
		Models:         models,
		ModelCatalog:   catalog,
		DashScopeKey:   b.secret(ctx, config.DashScopeKeyRef, config.QwenKeyRef) != "",
		Region:         settings.EffectiveRegion(),
		EmbeddingModel: settings.EffectiveEmbeddingModel(),
		RerankModel:    settings.EffectiveRerankModel(),
		Docs:           b.helpIndexed(settings),
		Setup:          connectCmd,
	}
	if !ready {
		switch {
		case !connected:
			status.Problem = "请将接入提示词粘贴给本机 Codex 完成接入，或点击“自动检测并接入本机 Codex”。"
		case !probe.Installed:
			status.Problem = firstOf(probe.Problem, "未在本机找到 Codex CLI，请重新粘贴接入提示词或检查 Codex 路径。")
		case !probe.LoggedIn:
			status.Problem = firstOf(probe.Problem, "本机 Codex CLI 尚未登录，请在本机终端运行 codex login 登录后重试。")
		}
	}
	status.Targets = b.assistantTargets(ctx, cfg, status)
	return status
}

// configureAssistant binds or updates local Codex CLI settings and/or optional Bailian vector retrieval settings.
func (b *APIBackend) configureAssistant(ctx context.Context, cfg *config.Config, r api.Request) (any, error) {
	var input api.AssistantConfigInput
	if err := api.DecodeBody(r.Body, &input); err != nil {
		return nil, err
	}
	dashscopeKey := strings.TrimSpace(input.DashScopeKey)
	input.DashScopeKey = ""

	settings := cfg.Settings.Assistant
	if settings.Provider != "" || config.IsLegacyModel(settings.Model) {
		settings.Model = ""
	}
	settings.Provider, settings.BaseURL, settings.KeyRef = "", "", ""

	switch input.Action {
	case "disconnect":
		settings.Connected = false
		settings.CodexPath = ""
		settings.CodexHome = ""
		if _, err := b.options.Editor.Update(ctx, "settings.yaml", func(old []byte) ([]byte, error) {
			return config.SetAssistant(old, settings)
		}); err != nil {
			return nil, err
		}
		b.invalidateCodexProbe()
		if b.options.Cloud != nil {
			b.options.Cloud.NotifyChange()
		}
		return b.assistantStatus(ctx, b.options.Config.Snapshot()), nil
	case "clear_dashscope":
		if err := b.clearSecret(ctx, config.DashScopeKeyRef, config.QwenKeyRef); err != nil {
			return nil, &api.Fault{Status: 500, Code: "secret_save_failed", Message: "清除百炼密钥失败", Cause: err}
		}
		return b.assistantStatus(ctx, b.options.Config.Snapshot()), nil
	}

	if input.Connected != nil {
		settings.Connected = *input.Connected
	}
	if input.CodexPath != nil {
		settings.CodexPath = strings.TrimSpace(*input.CodexPath)
	}
	if input.CodexHome != nil {
		settings.CodexHome = strings.TrimSpace(*input.CodexHome)
	}
	if input.WorkDir != nil {
		settings.WorkDir = strings.TrimSpace(*input.WorkDir)
	}
	if input.Model != nil {
		settings.Model = strings.TrimSpace(*input.Model)
	}
	if input.ReasoningEffort != nil {
		settings.ReasoningEffort = strings.TrimSpace(*input.ReasoningEffort)
	}
	if input.Sandbox != nil {
		settings.Sandbox = strings.TrimSpace(*input.Sandbox)
	}
	if input.ApprovalPolicy != nil {
		settings.ApprovalPolicy = strings.TrimSpace(*input.ApprovalPolicy)
	}
	if input.QuestionNotify != nil {
		v := *input.QuestionNotify
		settings.QuestionNotify = &v
	}
	if input.Proxy != nil {
		settings.Proxy = strings.TrimSpace(*input.Proxy)
	}
	if input.Region != nil {
		settings.Region = strings.TrimSpace(*input.Region)
	}
	if input.EmbeddingModel != nil {
		settings.EmbeddingModel = strings.TrimSpace(*input.EmbeddingModel)
	}
	if input.RerankModel != nil {
		settings.RerankModel = strings.TrimSpace(*input.RerankModel)
	}

	if err := settings.Check(); err != nil {
		return nil, invalidAPI(err.Error())
	}

	codexTouched := input.Action == "auto_detect" || input.Action == "test" || input.Connected != nil ||
		input.CodexPath != nil || input.CodexHome != nil || input.WorkDir != nil || input.Model != nil ||
		input.ReasoningEffort != nil || input.Sandbox != nil || input.ApprovalPolicy != nil || input.Proxy != nil

	if codexTouched {
		probe := b.probeCodexCached(ctx, settings, true)
		if !probe.Installed {
			return nil, &api.Fault{Status: 400, Code: "codex_not_found", Message: "没有保存：" + firstOf(probe.Problem, "未在本机找到可用的 Codex CLI")}
		}
		if !probe.LoggedIn {
			return nil, &api.Fault{Status: 400, Code: "codex_not_logged_in", Message: "没有保存：" + firstOf(probe.Problem, "本机 Codex CLI 尚未登录，请先运行 codex login")}
		}
		if settings.CodexPath == "" && probe.BinaryPath != "" && !codex.IsManagedVersionedPath(probe.BinaryPath) {
			settings.CodexPath = probe.BinaryPath
		} else if settings.CodexPath != "" && codex.IsManagedVersionedPath(settings.CodexPath) && input.CodexPath == nil {
			// Stop pinning auto-updated WindowsApps / OpenAI\Codex\bin\<hash> folders so future Codex updates resolve cleanly.
			settings.CodexPath = ""
		}
		if settings.CodexHome == "" && probe.CodexHome != "" {
			settings.CodexHome = probe.CodexHome
		}
		if input.Action == "auto_detect" || input.Connected == nil && (input.CodexPath != nil || input.CodexHome != nil) {
			settings.Connected = true
		}
		if input.Action == "test" {
			return b.assistantStatus(ctx, b.options.Config.Snapshot()), nil
		}
	}

	// Optional 百炼 (DashScope): validate only when vector fields or DashScope key were submitted.
	searchChanged := dashscopeKey != "" || input.Region != nil || input.EmbeddingModel != nil || input.RerankModel != nil
	if searchChanged {
		probeCtx, cancel := context.WithTimeout(ctx, 40*time.Second)
		defer cancel()
		failed := func(part string, err error) error {
			var fault *api.Fault
			if errors.As(err, &fault) {
				return &api.Fault{Status: 400, Code: fault.Code, Message: "没有保存：" + part + "：" + fault.Message}
			}
			return invalidAPI("没有保存：" + part + "：连接失败")
		}
		client := dashScope{
			base:      firstOf(b.options.DashScopeURL, settings.DashScopeURL()),
			key:       firstOf(dashscopeKey, b.secret(ctx, config.DashScopeKeyRef, config.QwenKeyRef)),
			embedding: settings.EffectiveEmbeddingModel(),
			rerank:    settings.EffectiveRerankModel(),
			client:    &http.Client{Timeout: 30 * time.Second},
		}
		if client.key == "" {
			return nil, invalidAPI("请先粘贴选配的百炼 API Key")
		}
		if _, err := client.embed(probeCtx, []string{"lgmon"}); err != nil {
			return nil, failed("百炼向量模型", err)
		}
		if _, err := client.rerankScores(probeCtx, "lgmon", []string{"lgmon 是监控工具", "天气不错"}); err != nil {
			return nil, failed("百炼 rerank 模型", err)
		}
	}

	if dashscopeKey != "" {
		if err := b.options.Secrets.Set(ctx, config.DashScopeKeyRef, []byte(dashscopeKey)); err != nil {
			return nil, &api.Fault{Status: 500, Code: "secret_save_failed", Message: "加密保存百炼 API Key 失败，请检查服务日志", Cause: err}
		}
	}
	if _, err := b.options.Editor.Update(ctx, "settings.yaml", func(old []byte) ([]byte, error) {
		return config.SetAssistant(old, settings)
	}); err != nil {
		return nil, err
	}
	b.invalidateCodexProbe()
	if b.options.Cloud != nil {
		b.options.Cloud.NotifyChange()
	}
	if searchChanged {
		b.refreshKnowledge()
	}
	return b.assistantStatus(ctx, b.options.Config.Snapshot()), nil
}

func firstOf(values ...string) string {
	for _, value := range values {
		if value != "" {
			return value
		}
	}
	return ""
}

type assistantTool struct {
	name, description, label string
	properties               map[string]any
	required                 []string
	schema                   map[string]any
	mcp, readOnly, confirm   bool
	direct                   bool
	run                      func(ctx context.Context, cfg *config.Config, input map[string]any) (any, error)
}

func text(input map[string]any, name string) string {
	value, _ := input[name].(string)
	return strings.TrimSpace(value)
}

func (b *APIBackend) assistantTools(toolbox api.AssistantToolbox, turn *assistantTurn) []assistantTool {
	tools := []assistantTool{
		{
			name: "search_help", label: assistantLabel("search_help"), readOnly: true, direct: true,
			description: "在 lgmon 知识库里查找使用说明、服务资料和服务文档（未配置选配百炼时按关键词查找，配置后自动融合向量语义检索）。",
			properties:  map[string]any{"q": map[string]any{"type": "string", "description": "问题或关键词"}},
			required:    []string{"q"},
			run: func(ctx context.Context, cfg *config.Config, input map[string]any) (any, error) {
				query := text(input, "q")
				if query == "" {
					return nil, invalidAPI("q 不能为空")
				}
				hits, note, err := b.searchHelp(ctx, cfg, query)
				if err != nil {
					return nil, err
				}
				result := map[string]any{"passages": hits}
				if note != "" {
					result["note"] = note
				}
				if len(hits) == 0 {
					result["note"] = "说明里没有找到相关内容；照实告诉用户，不要编造功能。"
				}
				return result, nil
			},
		},
		turn.openPage(),
		turn.controlUITool(),
		turn.renderWidgetTool(),
	}
	if turn.canAskUser() {
		tools = append(tools, turn.askUserTool())
	}

	if toolbox != nil {
		for _, tool := range toolbox.Tools() {
			tools = append(tools, assistantTool{
				name: tool.Name, description: tool.Description, label: assistantLabel(tool.Name),
				schema: tool.Schema, mcp: true, readOnly: tool.ReadOnly, confirm: tool.Confirm,
				direct: directCodexTools[tool.Name],
			})
		}
		tools = append(tools,
			assistantTool{
				name: "lgmon_list_tools", label: assistantLabel("lgmon_list_tools"), readOnly: true, direct: true,
				description: "搜索 lgmon 的其他扩展 MCP 工具（如飞书、内网共享、团队、归档、批处理任务、卡片模板、自定义视图等），返回工具名、说明和参数 Schema。",
				properties:  map[string]any{"q": map[string]any{"type": "string", "description": "可选关键词，例如 feishu、lan、team、archive、job、template"}},
				run: func(_ context.Context, _ *config.Config, input map[string]any) (any, error) {
					q := strings.ToLower(text(input, "q"))
					out := []map[string]any{}
					for _, t := range turn.tools {
						if !t.mcp || t.direct {
							continue
						}
						if q != "" && !strings.Contains(strings.ToLower(t.name+" "+t.description+" "+t.label), q) {
							continue
						}
						out = append(out, map[string]any{
							"name": t.name, "label": t.label, "description": t.description, "schema": t.schema,
						})
					}
					return map[string]any{"tools": out, "count": len(out)}, nil
				},
			},
			assistantTool{
				name: "lgmon_call", label: assistantLabel("lgmon_call"), readOnly: false, direct: true,
				description: "调用通过 lgmon_list_tools 查到的任意 lgmon 扩展工具。",
				properties: map[string]any{
					"tool":      map[string]any{"type": "string", "description": "工具名"},
					"arguments": map[string]any{"type": "object", "description": "传给该工具的参数对象"},
				},
				required: []string{"tool"},
				run: func(ctx context.Context, _ *config.Config, input map[string]any) (any, error) {
					name := text(input, "tool")
					if name == "" || name == "lgmon_call" || name == "lgmon_list_tools" {
						return nil, invalidAPI("请提供有效的扩展工具名")
					}
					rawArgs, _ := json.Marshal(input["arguments"])
					if len(rawArgs) == 0 || string(rawArgs) == "null" {
						rawArgs = []byte("{}")
					}
					out, failed := turn.callByName(ctx, "meta-"+name, name, rawArgs)
					if failed {
						return nil, &api.Fault{Status: 400, Code: "tool_failed", Message: out}
					}
					var decoded any
					if json.Unmarshal([]byte(out), &decoded) == nil {
						return decoded, nil
					}
					return map[string]string{"output": out}, nil
				},
			},
		)
	}
	return tools
}

// assistantTurn tracks one Codex-backed Bohemia conversation turn.
type assistantTurn struct {
	backend         *APIBackend
	tools           []assistantTool
	toolbox         api.AssistantToolbox
	emit            func(string, any) error
	lang            string
	remoteJob       bool
	monitors        map[string]string
	boards          map[string]string
	sessionApproved map[string]bool
	mu              sync.Mutex
}

func (t *assistantTurn) canAskUser() bool {
	if t == nil || t.remoteJob || t.toolbox == nil {
		return false
	}
	_, ok := t.toolbox.(api.AssistantQuestioner)
	return ok
}

// AssistantChat executes a turn via the local Codex CLI, streaming coding-agent steps, live terminal output,
// dynamic lgmon tool calls, interactive approvals, and bespoke lgmon visual widgets over SSE.
func (b *APIBackend) AssistantChat(ctx context.Context, input api.AssistantInput, toolbox api.AssistantToolbox, emit func(string, any) error) error {
	if err := b.licensed(api.AssistantChat); err != nil {
		return err
	}
	cfg := b.options.Config.Snapshot()
	// Security: Read-only LAN guests must never execute local or remote Codex CLI commands,
	// regardless of whether webBoards/webServices narrowing is configured.
	if principal, ok := api.CurrentPrincipal(ctx); ok && principal.Guest {
		return &api.Fault{
			Status:  403,
			Code:    "guest_codex_forbidden",
			Message: "内网只读访客模式下无法使用 Codex CLI 驱动的波西米亚（可在本机使用或解锁内网完全访问权限）。",
		}
	}

	if targetID := strings.TrimSpace(input.DeviceID); targetID != "" {
		selfID := ""
		if b.options.Cloud != nil {
			selfID = b.options.Cloud.DeviceID()
		}
		if targetID != selfID {
			return b.runRemoteAssistant(ctx, targetID, input, toolbox, emit)
		}
	}

	settings := cfg.Settings.Assistant
	connected := settings.Connected || settings.CodexPath != "" || settings.CodexHome != ""
	if !connected {
		return &api.Fault{
			Status:  409,
			Code:    "assistant_not_configured",
			Message: assistantName + "还没有接入本机 Codex CLI。请复制接入提示词粘贴给本机 Codex，或在“设置 → " + assistantName + "”点击自动检测接入。",
		}
	}

	isRemoteJob := false
	if principal, ok := api.CurrentPrincipal(ctx); ok && principal.Name == "remote-bohemia" {
		isRemoteJob = true
	}

	turn := &assistantTurn{
		backend:         b,
		toolbox:         toolbox,
		emit:            emit,
		lang:            strings.TrimSpace(input.Lang),
		remoteJob:       isRemoteJob,
		monitors:        map[string]string{},
		boards:          map[string]string{},
		sessionApproved: map[string]bool{},
	}
	turn.tools = b.assistantTools(toolbox, turn)

	monitors, _ := b.monitors(ctx, cfg)
	boards, _ := b.boardList(ctx, cfg)
	for _, m := range monitors {
		turn.monitors[m.ID] = m.Name
	}
	for _, board := range boards {
		turn.boards[board.ID] = board.Name
	}

	system := assistantPersona + b.assistantSituation(ctx, cfg, input.Page, monitors, boards)
	dynamicTools := make([]codex.DynamicTool, 0, len(turn.tools))
	for _, tool := range turn.tools {
		if !tool.direct {
			continue
		}
		schema := tool.schema
		if schema == nil {
			req := tool.required
			if req == nil {
				req = []string{}
			}
			schema = map[string]any{"type": "object", "properties": tool.properties, "required": req}
		}
		dynamicTools = append(dynamicTools, codex.DynamicTool{
			Name:        tool.name,
			Description: tool.description,
			InputSchema: schema,
		})
	}

	lastUserText := strings.TrimSpace(input.Messages[len(input.Messages)-1].Text)
	fallbackPrompt := buildTranscriptPrompt(input.Messages)
	prompt := lastUserText
	if input.ThreadID == "" && len(input.Messages) > 1 {
		prompt = fallbackPrompt
	} else if input.ThreadID != "" {
		if ctxNote := pageTurnContext(input.Page, turn.monitors, turn.boards); ctxNote != "" {
			prompt = ctxNote + "\n\n" + lastUserText
		}
	}

	model := firstOf(strings.TrimSpace(input.Model), settings.EffectiveModel())
	effort := firstOf(strings.TrimSpace(input.ReasoningEffort), settings.EffectiveReasoningEffort())
	defaultSandbox := settings.EffectiveSandbox()
	defaultApproval := settings.EffectiveApprovalPolicy()
	sandbox := firstOf(strings.TrimSpace(input.Sandbox), defaultSandbox)
	approval := firstOf(strings.TrimSpace(input.ApprovalPolicy), defaultApproval)
	// Remote read-only tokens must not escalate Codex sandbox or approval policy beyond configured defaults.
	if p, ok := api.CurrentPrincipal(ctx); ok && !p.Local && !p.LANFull && !p.Scope.Allows(api.ScopeConfig) {
		if sandboxRank(sandbox) > sandboxRank(defaultSandbox) {
			sandbox = defaultSandbox
		}
		if approvalRank(approval) > approvalRank(defaultApproval) {
			approval = defaultApproval
		}
	}

	req := codex.TurnRequest{
		Launch:                b.launchConfig(settings),
		ThreadID:              strings.TrimSpace(input.ThreadID),
		FallbackPrompt:        fallbackPrompt,
		Prompt:                prompt,
		DeveloperInstructions: system,
		Model:                 model,
		ReasoningEffort:       effort,
		Sandbox:               sandbox,
		ApprovalPolicy:        approval,
		DynamicTools:          dynamicTools,
	}

	defer api.RegisterRunSteerer(ctx, nil)
	callbacks := codex.Callbacks{
		OnThreadReady: func(threadID, version, resolvedModel string) error {
			return emit("meta", map[string]any{
				"threadId":       threadID,
				"codexVersion":   version,
				"model":          firstOf(resolvedModel, model),
				"effort":         effort,
				"sandbox":        sandbox,
				"approvalPolicy": approval,
			})
		},
		OnTurnStarted: func(steer func(context.Context, string) error) {
			api.RegisterRunSteerer(ctx, steer)
		},
		OnRecovery: func(reason string) error {
			api.RegisterRunSteerer(ctx, nil)
			b.invalidateCodexProbe()
			return emit("recovery", map[string]any{
				"reason": reason,
			})
		},
		OnReasoning: func(id, delta, fullText, state string) error {
			payload := map[string]any{"id": id, "state": state}
			if delta != "" {
				payload["delta"] = delta
			}
			if fullText != "" {
				payload["text"] = fullText
			}
			return emit("reasoning", payload)
		},
		OnCommentary: func(id, delta, fullText, state string) error {
			payload := map[string]any{"id": id, "state": state}
			if delta != "" {
				payload["delta"] = delta
			}
			if fullText != "" {
				payload["text"] = fullText
			}
			return emit("commentary", payload)
		},
		OnTextDelta: func(id, delta string) error {
			return emit("text", map[string]any{"id": id, "delta": delta})
		},
		OnCommand: func(ev codex.CommandEvent) error {
			payload := map[string]any{
				"id":             ev.ID,
				"command":        ev.Command,
				"displayCommand": ev.DisplayCommand,
				"actionKind":     ev.ActionKind,
				"cwd":            ev.Cwd,
				"state":          ev.State,
			}
			if ev.OutputDelta != "" {
				payload["outputDelta"] = ev.OutputDelta
			}
			if ev.Output != "" {
				out := truncateUTF8(ev.Output, 16*1024, "\n…（输出过长已截断）")
				payload["output"] = out
			}
			if ev.ExitCode != nil {
				payload["exitCode"] = *ev.ExitCode
			}
			if ev.DurationMs > 0 {
				payload["durationMs"] = ev.DurationMs
			}
			return emit("command", payload)
		},
		OnFileChange: func(ev codex.FileChangeEvent) error {
			return emit("file_change", map[string]any{
				"id":      ev.ID,
				"changes": ev.Changes,
				"state":   ev.State,
			})
		},
		OnPlan: func(ev codex.PlanEvent) error {
			return emit("plan", ev)
		},
		OnMCPTool: func(ev codex.MCPToolEvent) error {
			detail := ev.Server
			if detail != "" {
				detail += " / " + ev.Tool
			} else {
				detail = ev.Tool
			}
			payload := map[string]any{
				"id":       ev.ID,
				"name":     ev.Tool,
				"label":    assistantLabelForLang(ev.Tool, turn.lang),
				"detail":   detail,
				"state":    ev.State,
				"source":   "mcp",
				"server":   ev.Server,
				"category": assistantToolCategory(ev.Tool),
			}
			if ev.Arguments != "" && ev.Arguments != "{}" {
				payload["arguments"] = ev.Arguments
			}
			if ev.Output != "" {
				payload["output"] = truncateUTF8(ev.Output, 4096, "…")
			}
			if ev.DurationMs > 0 {
				payload["durationMs"] = ev.DurationMs
			}
			return emit("tool", payload)
		},
		OnWebSearch: func(id, query, state string) error {
			return emit("tool", map[string]any{
				"id":       id,
				"name":     "web_search",
				"label":    assistantLabelForLang("web_search", turn.lang),
				"detail":   query,
				"state":    state,
				"source":   "web",
				"category": "search",
			})
		},
		OnTokenUsage: func(usage codex.TokenUsage) error {
			return emit("usage", usage)
		},
		OnDynamicToolCall: func(toolCtx context.Context, callID, name string, args json.RawMessage) codex.DynamicToolResult {
			output, failed := turn.callByName(toolCtx, callID, name, args)
			return codex.DynamicToolResult{Output: output, Success: !failed}
		},
		OnApproval: func(appCtx context.Context, req codex.ApprovalRequest) codex.ApprovalResponse {
			if toolbox == nil {
				return codex.ApprovalResponse{Approved: false}
			}
			id, wait := toolbox.Approval()
			consequence := req.Reason
			if consequence == "" {
				switch req.Kind {
				case "command":
					consequence = "将在本机执行这条命令，可读取或修改本机状态。"
				case "file_change":
					consequence = "将修改本机磁盘上的文件内容。"
				default:
					consequence = "Codex 请求扩大当前回合的本机访问权限。"
				}
			}
			subject := strings.TrimSpace(req.Cwd)
			if req.Kind != "command" && subject == "" {
				subject = firstLinePreview(req.Command, 96)
			}
			confirmPayload := map[string]any{
				"id":           id,
				"call":         req.CallID,
				"kind":         req.Kind,
				"name":         req.Kind,
				"label":        firstOf(req.Summary, "确认本机操作"),
				"subject":      subject,
				"command":      req.Command,
				"cwd":          req.Cwd,
				"consequence":  consequence,
				"allowSession": true,
			}
			if len(req.Files) > 0 {
				confirmPayload["files"] = req.Files
			}
			_ = emit("confirm", confirmPayload)
			ans := wait(appCtx)
			_ = emit("confirmed", map[string]any{"id": id, "approved": ans.Approved, "scope": ans.Scope})
			return codex.ApprovalResponse{Approved: ans.Approved, Scope: ans.Scope}
		},
		OnUserInput: func(inputCtx context.Context, req codex.UserInputRequest) codex.UserInputResponse {
			res := turn.askUser(inputCtx, req, "codex")
			return codex.UserInputResponse{Answers: res.Answers, Cancelled: res.Cancelled || res.TimedOut}
		},
	}

	if err := b.options.Codex.RunTurn(ctx, req, callbacks); err != nil {
		if errors.Is(err, context.Canceled) {
			return err
		}
		var fault *api.Fault
		if errors.As(err, &fault) {
			return fault
		}
		return &api.Fault{Status: 502, Code: "codex_turn_failed", Message: err.Error(), Cause: err}
	}
	return nil
}

func truncateUTF8(s string, maxBytes int, suffix string) string {
	if len(s) <= maxBytes {
		return s
	}
	// Walk backward from the byte boundary so multi-byte UTF-8 runes (e.g. CJK) are never split.
	cut := maxBytes
	for cut > 0 && (s[cut]&0xc0) == 0x80 {
		cut--
	}
	return s[:cut] + suffix
}

func buildTranscriptPrompt(messages []api.AssistantMessage) string {
	if len(messages) == 0 {
		return ""
	}
	if len(messages) == 1 {
		return strings.TrimSpace(messages[0].Text)
	}
	var out strings.Builder
	out.WriteString("以下是之前几轮对话的上下文摘要，请基于此继续回答最后一条用户消息：\n\n")
	for _, m := range messages[:len(messages)-1] {
		role := "用户"
		if m.Role == "assistant" {
			role = "波西米亚"
		}
		body := truncateUTF8(strings.TrimSpace(m.Text), 1500, "…")
		out.WriteString(role + "：" + body + "\n\n")
	}
	out.WriteString("最新用户消息：\n" + strings.TrimSpace(messages[len(messages)-1].Text))
	return out.String()
}

func (t *assistantTurn) openPage() assistantTool {
	return assistantTool{
		name: "open_page", label: assistantLabel("open_page"), readOnly: true, direct: true,
		description: "把用户正在看的 lgmon 界面直接切换到另一页，例如 #/devices、#/alerts、#/explore、#/settings/assistant、#/boards/<面板ID>、#/monitors/<服务ID>。",
		properties:  map[string]any{"page": map[string]any{"type": "string", "description": "站内地址"}},
		required:    []string{"page"},
		run: func(_ context.Context, _ *config.Config, input map[string]any) (any, error) {
			t.mu.Lock()
			hash, name, ok := sitePage(text(input, "page"), t.monitors, t.boards)
			t.mu.Unlock()
			if !ok {
				return nil, invalidAPI("没有这个页面：" + text(input, "page") + "。只能使用合法的站内地址。")
			}
			if err := t.emit("navigate", map[string]string{"hash": hash}); err != nil {
				return nil, err
			}
			return map[string]string{"opened": name, "page": hash}, nil
		},
	}
}

func (t *assistantTurn) controlUITool() assistantTool {
	return assistantTool{
		name: "control_ui", label: assistantLabel("control_ui"), readOnly: true, direct: true,
		description: "像电脑控制一样接管并驱动用户左侧的 lgmon 界面（仅在批量整理页面、跨页操作或用户明确要求操控界面时调用，纯问答/简单查询绝不要调用）。支持 action：takeover（声明接管并锁定左侧交互）、navigate（跳转站内页面）、focus（滚动定位并框选高亮元素）、highlight（脉冲标记目标）、click（点击安全只读标签/筛选/视图控件）、scroll（滚动浏览区域）、release（完成并归还左侧控制权）。",
		properties: map[string]any{
			"action": map[string]any{
				"type":        "string",
				"enum":        []string{"takeover", "navigate", "focus", "highlight", "click", "scroll", "release"},
				"description": "界面操作类型",
			},
			"route":      map[string]any{"type": "string", "description": "可选站内地址（如 #/alerts、#/boards/main、#/monitors/api），navigate 时必填"},
			"target":     map[string]any{"type": "string", "description": "可选目标标识：服务 ID、面板 ID、告警 ID、链接 href 或页面元素文字关键词"},
			"label":      map[string]any{"type": "string", "description": "给用户看的当前操作步骤简短人话说明，如“切换到告警中心排查触发告警”"},
			"reason":     map[string]any{"type": "string", "description": "takeover 时简要说明为何接管左侧界面"},
			"step":       map[string]any{"type": "integer", "description": "可选当前步骤序号（从 1 开始）"},
			"totalSteps": map[string]any{"type": "integer", "description": "可选总步骤数"},
		},
		required: []string{"action"},
		run: func(_ context.Context, _ *config.Config, input map[string]any) (any, error) {
			action := text(input, "action")
			switch action {
			case "takeover", "navigate", "focus", "highlight", "click", "scroll", "release":
			default:
				return nil, invalidAPI("不支持的界面操作类型：" + action)
			}
			routeRaw := text(input, "route")
			routeHash := ""
			routeName := ""
			if routeRaw != "" {
				t.mu.Lock()
				h, n, ok := sitePage(routeRaw, t.monitors, t.boards)
				t.mu.Unlock()
				if !ok {
					return nil, invalidAPI("没有这个页面：" + routeRaw + "。只能使用合法的站内地址。")
				}
				routeHash, routeName = h, n
			} else if action == "navigate" {
				return nil, invalidAPI("navigate 操作必须提供合法的 route 站内地址")
			}
			target := text(input, "target")
			label := text(input, "label")
			reason := text(input, "reason")
			payload := map[string]any{
				"action": action,
			}
			if routeHash != "" {
				payload["route"] = routeHash
				payload["routeName"] = routeName
			}
			if target != "" {
				payload["target"] = target
			}
			if label != "" {
				payload["label"] = label
			}
			if reason != "" {
				payload["reason"] = reason
			}
			if step, ok := input["step"].(float64); ok && step > 0 {
				payload["step"] = int(step)
			}
			if total, ok := input["totalSteps"].(float64); ok && total > 0 {
				payload["totalSteps"] = int(total)
			}
			if err := t.emit("ui_action", payload); err != nil {
				return nil, err
			}
			return map[string]any{
				"ok":        true,
				"action":    action,
				"route":     routeHash,
				"routeName": routeName,
				"target":    target,
			}, nil
		},
	}
}

func (t *assistantTurn) renderWidgetTool() assistantTool {
	return assistantTool{
		name: "render_ui_widget", label: assistantLabel("render_ui_widget"), readOnly: true, direct: true,
		description: "在波西米亚对话里渲染一块 lgmon 专属交互式可视化 UI 卡片。kind 可选：processes（本机进程与端口实时表，支持一键加入监控）、services（服务健康心跳卡）、alerts（可交互确认/静音告警卡）、devices（设备 CPU/内存/磁盘遥测卡）、query（带折线图与 CSV 导出的数据表）、receipt（变更回执卡）。",
		properties: map[string]any{
			"kind":     map[string]any{"type": "string", "enum": []string{"processes", "services", "alerts", "devices", "query", "receipt"}},
			"title":    map[string]any{"type": "string", "description": "卡片标题"},
			"subtitle": map[string]any{"type": "string", "description": "可选副标题或统计摘要"},
			"data":     map[string]any{"type": "object", "description": "结构化数据对象，如 processes 传 {items:[{name,pid,port,cpuPercent,rss,monitoredBy}]}；services 传 {items:[{id,name,state,uptime,latencyMs,issue,href}]}；query 传 {columns,rows}"},
		},
		required: []string{"kind", "title", "data"},
		run: func(_ context.Context, _ *config.Config, input map[string]any) (any, error) {
			kind := text(input, "kind")
			switch kind {
			case "processes", "services", "alerts", "devices", "query", "receipt":
			default:
				return nil, invalidAPI("不支持的卡片类型：" + kind)
			}
			title := firstOf(text(input, "title"), "可视化视图")
			subtitle := text(input, "subtitle")
			data, ok := input["data"].(map[string]any)
			if !ok {
				return nil, invalidAPI("data 必须是 JSON 对象")
			}
			w := assistantWidget{
				ID:       "custom-" + fmt.Sprint(t.backend.options.Now().UnixNano()),
				Kind:     kind,
				Source:   "explicit",
				Title:    title,
				Subtitle: subtitle,
				Data:     data,
			}
			if err := t.emit("widget", w); err != nil {
				return nil, err
			}
			return map[string]any{"rendered": true, "kind": kind, "title": title}, nil
		},
	}
}

func (t *assistantTurn) askUserTool() assistantTool {
	return assistantTool{
		name: "ask_user", label: assistantLabel("ask_user"), readOnly: true, direct: true,
		description: "向用户弹出一个交互式提问卡片并阻塞等待用户回答（同时触发系统桌面通知提醒）。当你确实需要用户做决策、选择方案或补充关键信息才能继续当前任务时调用它，不要只在正文里留个问题就结束回合。支持单个或多个问题，每个问题可提供 2~5 个具体选项并默认允许用户自定义输入。",
		properties: map[string]any{
			"title": map[string]any{"type": "string", "description": "可选卡片标题，例如「需要你确认部署方式」"},
			"questions": map[string]any{
				"type":        "array",
				"description": "1~6 个结构化问题；简单单问也可以直接填顶层 question/options 字段",
				"items": map[string]any{
					"type": "object",
					"properties": map[string]any{
						"id":          map[string]any{"type": "string", "description": "问题短 ID，例如 mode、scope"},
						"header":      map[string]any{"type": "string", "description": "简短标签（2~8 字），例如「部署方式」"},
						"question":    map[string]any{"type": "string", "description": "清晰完整的问题正文"},
						"multiSelect": map[string]any{"type": "boolean", "description": "是否允许同时选择多个选项，默认 false"},
						"allowOther":  map[string]any{"type": "boolean", "description": "是否显示自定义输入框，默认 true"},
						"isSecret":    map[string]any{"type": "boolean", "description": "是否以密文掩码输入，默认 false"},
						"options": map[string]any{
							"type":        "array",
							"description": "可选的候选项列表（2~5 个最佳）",
							"items": map[string]any{
								"type": "object",
								"properties": map[string]any{
									"label":       map[string]any{"type": "string", "description": "选项主标签"},
									"description": map[string]any{"type": "string", "description": "可选补充说明"},
								},
								"required": []string{"label"},
							},
						},
					},
					"required": []string{"question"},
				},
			},
			"question":    map[string]any{"type": "string", "description": "单问题简写：直接写问题正文"},
			"header":      map[string]any{"type": "string", "description": "单问题简写：简短标签"},
			"multiSelect": map[string]any{"type": "boolean", "description": "单问题简写：是否支持多选"},
			"allowOther":  map[string]any{"type": "boolean", "description": "单问题简写：是否允许自定义输入"},
			"options": map[string]any{
				"type":        "array",
				"description": "单问题简写：候选项列表",
				"items": map[string]any{
					"type": "object",
					"properties": map[string]any{
						"label":       map[string]any{"type": "string"},
						"description": map[string]any{"type": "string"},
					},
					"required": []string{"label"},
				},
			},
		},
		run: func(ctx context.Context, _ *config.Config, input map[string]any) (any, error) {
			req, err := parseAskUserInput(input)
			if err != nil {
				return nil, invalidAPI(err.Error())
			}
			res := t.askUser(ctx, req, "tool")
			if res.TimedOut {
				return map[string]any{
					"answered": false,
					"timedOut": true,
					"note":     "等待用户回答已超时。请保留当前进展，用简洁文字说明待确认事项并提示用户稍后回复继续，不要丢弃已完成的工作。",
				}, nil
			}
			if res.Cancelled {
				return map[string]any{
					"answered":  false,
					"cancelled": true,
					"note":      "用户跳过了这次提问。请尊重用户选择：暂停依赖该决策的步骤或简短说明备选方案，不要立刻重复弹出相同问题。",
				}, nil
			}
			lines := make([]string, 0, len(req.Questions))
			for _, q := range req.Questions {
				if vals := res.Answers[q.ID]; len(vals) > 0 {
					label := firstOf(q.Header, q.Question, q.ID)
					lines = append(lines, label+"："+strings.Join(vals, "、"))
				}
			}
			return map[string]any{
				"answered": true,
				"answers":  res.Answers,
				"summary":  strings.Join(lines, "；"),
			}, nil
		},
	}
}

func parseAskUserOptions(raw any) []codex.UserInputOption {
	items, ok := raw.([]any)
	if !ok || len(items) == 0 {
		return nil
	}
	opts := make([]codex.UserInputOption, 0, min(len(items), 12))
	for _, entry := range items {
		if len(opts) >= 12 {
			break
		}
		switch v := entry.(type) {
		case string:
			if label := strings.TrimSpace(v); label != "" {
				opts = append(opts, codex.UserInputOption{Label: label})
			}
		case map[string]any:
			label := firstOf(text(v, "label"), text(v, "title"), text(v, "value"))
			if label == "" {
				continue
			}
			opts = append(opts, codex.UserInputOption{
				Label:       label,
				Description: firstOf(text(v, "description"), text(v, "desc"), text(v, "hint")),
			})
		}
	}
	return opts
}

func parseAskUserInput(input map[string]any) (codex.UserInputRequest, error) {
	req := codex.UserInputRequest{
		Title:      text(input, "title"),
		IsBlocking: true,
	}
	if rawList, ok := input["questions"].([]any); ok && len(rawList) > 0 {
		for _, entry := range rawList {
			if len(req.Questions) >= 6 {
				break
			}
			obj, ok := entry.(map[string]any)
			if !ok {
				continue
			}
			qText := firstOf(text(obj, "question"), text(obj, "prompt"), text(obj, "text"))
			if qText == "" {
				continue
			}
			opts := parseAskUserOptions(obj["options"])
			allowOther := true
			if v, ok := obj["allowOther"].(bool); ok {
				allowOther = v
			} else if v, ok := obj["isOther"].(bool); ok {
				allowOther = v
			}
			if len(opts) == 0 {
				allowOther = true
			}
			multi, _ := obj["multiSelect"].(bool)
			secret, _ := obj["isSecret"].(bool)
			req.Questions = append(req.Questions, codex.UserInputQuestion{
				ID:          text(obj, "id"),
				Header:      text(obj, "header"),
				Question:    qText,
				IsOther:     allowOther,
				IsSecret:    secret,
				MultiSelect: multi,
				Options:     opts,
			})
		}
	} else if qText := firstOf(text(input, "question"), text(input, "prompt")); qText != "" {
		opts := parseAskUserOptions(input["options"])
		allowOther := true
		if v, ok := input["allowOther"].(bool); ok {
			allowOther = v
		} else if v, ok := input["isOther"].(bool); ok {
			allowOther = v
		}
		if len(opts) == 0 {
			allowOther = true
		}
		multi, _ := input["multiSelect"].(bool)
		secret, _ := input["isSecret"].(bool)
		req.Questions = append(req.Questions, codex.UserInputQuestion{
			ID:          text(input, "id"),
			Header:      text(input, "header"),
			Question:    qText,
			IsOther:     allowOther,
			IsSecret:    secret,
			MultiSelect: multi,
			Options:     opts,
		})
	}
	req.Questions = normalizeUserQuestions(req.Questions)
	if len(req.Questions) == 0 {
		return codex.UserInputRequest{}, fmt.Errorf("ask_user 至少需要提供一个非空的 question 问题内容")
	}
	return req, nil
}

func normalizeUserQuestions(raw []codex.UserInputQuestion) []codex.UserInputQuestion {
	if len(raw) == 0 {
		return nil
	}
	used := map[string]bool{}
	out := make([]codex.UserInputQuestion, 0, min(len(raw), 6))
	for _, q := range raw {
		if len(out) >= 6 {
			break
		}
		prompt := strings.TrimSpace(q.Question)
		if prompt == "" {
			continue
		}
		id := strings.TrimSpace(q.ID)
		if id == "" || used[id] {
			id = fmt.Sprintf("q%d", len(out)+1)
			for used[id] {
				id += "_"
			}
		}
		used[id] = true
		opts := make([]codex.UserInputOption, 0, min(len(q.Options), 12))
		for _, o := range q.Options {
			if len(opts) >= 12 {
				break
			}
			label := strings.TrimSpace(o.Label)
			if label == "" {
				continue
			}
			opts = append(opts, codex.UserInputOption{
				Label:       label,
				Description: strings.TrimSpace(o.Description),
			})
		}
		allowOther := q.IsOther || len(opts) == 0
		out = append(out, codex.UserInputQuestion{
			ID:          id,
			Header:      strings.TrimSpace(q.Header),
			Question:    prompt,
			IsOther:     allowOther,
			IsSecret:    q.IsSecret,
			MultiSelect: q.MultiSelect,
			Options:     opts,
		})
	}
	return out
}

func (t *assistantTurn) askUser(ctx context.Context, req codex.UserInputRequest, source string) api.AssistantQuestionResult {
	questions := normalizeUserQuestions(req.Questions)
	if len(questions) == 0 || !t.canAskUser() {
		return api.AssistantQuestionResult{Cancelled: true}
	}
	questioner := t.toolbox.(api.AssistantQuestioner)
	id, expiresAt, wait := questioner.Question()
	createdAt := t.backend.options.Now().UnixMilli()

	wireQuestions := make([]map[string]any, 0, len(questions))
	secretIDs := map[string]bool{}
	for _, q := range questions {
		if q.IsSecret {
			secretIDs[q.ID] = true
		}
		item := map[string]any{
			"id":          q.ID,
			"question":    q.Question,
			"allowOther":  q.IsOther,
			"multiSelect": q.MultiSelect,
		}
		if q.Header != "" {
			item["header"] = q.Header
		}
		if q.IsSecret {
			item["isSecret"] = true
		}
		if len(q.Options) > 0 {
			item["options"] = q.Options
		}
		wireQuestions = append(wireQuestions, item)
	}

	payload := map[string]any{
		"id":        id,
		"source":    source,
		"questions": wireQuestions,
		"createdAt": createdAt,
		"expiresAt": expiresAt,
	}
	if req.CallID != "" {
		payload["call"] = req.CallID
	}
	if strings.TrimSpace(req.Title) != "" {
		payload["title"] = strings.TrimSpace(req.Title)
	}
	_ = t.emit("question", payload)

	cfg := t.backend.options.Config.Snapshot()
	t.backend.notifyAssistantQuestion(cfg, t.lang, id, strings.TrimSpace(req.Title), questions, "", expiresAt)

	res := wait(ctx)
	emittedAnswers := make(map[string][]string, len(res.Answers))
	redacted := false
	for qid, vals := range res.Answers {
		if secretIDs[qid] {
			emittedAnswers[qid] = []string{"••••••"}
			redacted = true
			continue
		}
		emittedAnswers[qid] = vals
	}
	answeredPayload := map[string]any{
		"id":        id,
		"answers":   emittedAnswers,
		"cancelled": res.Cancelled,
		"timedOut":  res.TimedOut,
	}
	if redacted {
		answeredPayload["redacted"] = true
	}
	_ = t.emit("question_answered", answeredPayload)
	return res
}

func (b *APIBackend) effectivePanelURL(cfg *config.Config) string {
	if cfg != nil && strings.TrimSpace(cfg.Settings.PublicBaseURL) != "" {
		return strings.TrimRight(strings.TrimSpace(cfg.Settings.PublicBaseURL), "/")
	}
	if b.options.PanelURL != nil {
		if live := strings.TrimRight(strings.TrimSpace(b.options.PanelURL()), "/"); live != "" {
			return live
		}
	}
	if cfg != nil {
		return b.baseURL(cfg)
	}
	return ""
}

func buildAssistantQuestionToast(
	lang string,
	id string,
	title string,
	questions []codex.UserInputQuestion,
	remoteDeviceName string,
	panelURL string,
	now time.Time,
	expiresAt int64,
) notify.Toast {
	en := lang == "en"
	first := codex.UserInputQuestion{}
	if len(questions) > 0 {
		first = questions[0]
	}
	heading := strings.TrimSpace(title)
	if heading == "" {
		heading = strings.TrimSpace(first.Header)
	}
	var toastTitle string
	if en {
		if heading != "" {
			toastTitle = "Bohemia asks · " + heading
		} else {
			toastTitle = "Bohemia has a question"
		}
	} else {
		if heading != "" {
			toastTitle = "波西米亚提问 · " + heading
		} else {
			toastTitle = "波西米亚向你提问"
		}
	}

	var lines []string
	qLine := strings.TrimSpace(first.Question)
	if qLine == "" {
		if en {
			qLine = "Waiting for your answer to continue the conversation."
		} else {
			qLine = "正在等待你的回答以继续当前对话。"
		}
	}
	if len(questions) > 1 {
		if en {
			qLine = fmt.Sprintf("%s (%d questions)", qLine, len(questions))
		} else {
			qLine = fmt.Sprintf("%s（共 %d 个问题）", qLine, len(questions))
		}
	}
	lines = append(lines, qLine)

	if len(first.Options) > 0 {
		labels := make([]string, 0, min(len(first.Options), 3))
		for _, opt := range first.Options {
			if len(labels) >= 3 {
				break
			}
			if lbl := strings.TrimSpace(opt.Label); lbl != "" {
				labels = append(labels, lbl)
			}
		}
		if len(labels) > 0 {
			optLine := strings.Join(labels, " / ")
			if len(first.Options) > len(labels) {
				optLine += " …"
			}
			if en {
				lines = append(lines, "Options: "+optLine)
			} else {
				lines = append(lines, "选项："+optLine)
			}
		}
	}

	var attrParts []string
	if en {
		attrParts = append(attrParts, "Bohemia")
	} else {
		attrParts = append(attrParts, assistantName)
	}
	if strings.TrimSpace(remoteDeviceName) != "" {
		attrParts = append(attrParts, strings.TrimSpace(remoteDeviceName))
	}
	attrParts = append(attrParts, now.Local().Format("15:04"))

	expireSec := 1800
	if expiresAt > 0 {
		rem := int((expiresAt - now.UnixMilli()) / 1000)
		if rem >= 60 && rem <= 3600 {
			expireSec = rem
		}
	}
	shortTag := id
	if len(shortTag) > 16 {
		shortTag = shortTag[:16]
	}
	launchURL := toastDashboardLink(panelURL, "#/assistant")
	actionLabel := "立即回答"
	if en {
		actionLabel = "Reply now"
	}
	return notify.Toast{
		Title:         toastTitle,
		Message:       strings.Join(lines, "\n"),
		Lines:         lines,
		Attribution:   strings.Join(attrParts, " · "),
		Tone:          "brand",
		Tag:           "bohemia-q-" + shortTag,
		Group:         "lgmon-bohemia",
		Silent:        false,
		Sound:         "im",
		ExpireSeconds: expireSec,
		LaunchURL:     launchURL,
		ActionLabel:   actionLabel,
		ActionURL:     launchURL,
	}
}

// notifyAssistantQuestion pops a non-blocking OS system notification (Windows Toast / Android bridge)
// whenever Bohemia pauses on a Question Card so the user is alerted even while working in another app.
func (b *APIBackend) notifyAssistantQuestion(
	cfg *config.Config,
	lang string,
	id string,
	title string,
	questions []codex.UserInputQuestion,
	remoteDeviceName string,
	expiresAt int64,
) {
	if b == nil || b.options.Toast == nil {
		return
	}
	if cfg != nil && !cfg.Settings.Assistant.ShouldNotifyQuestion() {
		return
	}
	toast := buildAssistantQuestionToast(lang, id, title, questions, remoteDeviceName, b.effectivePanelURL(cfg), b.options.Now(), expiresAt)
	client := b.options.Toast
	logger := b.options.Logger
	go func() {
		toastCtx, cancel := context.WithTimeout(context.Background(), 12*time.Second)
		defer cancel()
		if _, err := client.Show(toastCtx, toast); err != nil && logger != nil {
			logger.Warn("Bohemia question system notification failed", "error", err)
		}
	}()
}

func (t *assistantTurn) callByName(ctx context.Context, callID, name string, rawArgs json.RawMessage) (string, bool) {
	var chosen *assistantTool
	for index := range t.tools {
		if t.tools[index].name == name {
			chosen = &t.tools[index]
			break
		}
	}
	if chosen == nil {
		return "没有名为 " + name + " 的工具", true
	}
	input := map[string]any{}
	raw := strings.TrimSpace(string(rawArgs))
	if raw == "" || raw == "null" {
		raw = "{}"
	}
	if err := json.Unmarshal([]byte(raw), &input); err != nil {
		return "工具参数不是有效的 JSON 对象", true
	}
	// Transparently unwrap lgmon_call so the trace shows one clean entry for the real inner tool
	// with its own callID instead of duplicate outer+inner rows.
	if chosen.name == "lgmon_call" {
		innerName := text(input, "tool")
		if innerName == "" || innerName == "lgmon_call" || innerName == "lgmon_list_tools" {
			return "请提供有效的扩展工具名", true
		}
		innerArgs, _ := json.Marshal(input["arguments"])
		if len(innerArgs) == 0 || string(innerArgs) == "null" {
			innerArgs = []byte("{}")
		}
		return t.callByName(ctx, callID, innerName, innerArgs)
	}
	t.mu.Lock()
	subject, href := assistantSubject(chosen.name, input, t.monitors, t.boards)
	t.mu.Unlock()
	displayLabel := assistantLabelForLang(chosen.name, t.lang)
	category := assistantToolCategory(chosen.name)
	started := t.backend.options.Now()
	report := func(state string, out string) {
		payload := map[string]any{
			"id":        callID,
			"name":      chosen.name,
			"label":     displayLabel,
			"detail":    subject,
			"state":     state,
			"change":    !chosen.readOnly,
			"source":    "lgmon",
			"category":  category,
			"startedAt": started.UnixMilli(),
		}
		if raw != "{}" {
			payload["arguments"] = truncateUTF8(raw, 1024, "…")
		}
		if out != "" {
			if stat := summarizeToolStat(chosen.name, out, t.lang); stat != "" {
				payload["stat"] = stat
			}
			payload["output"] = truncateUTF8(out, 4096, "…")
		}
		if state != "running" {
			if d := t.backend.options.Now().Sub(started).Milliseconds(); d >= 0 {
				payload["durationMs"] = d
			}
		}
		_ = t.emit("tool", payload)
	}

	if chosen.confirm && t.toolbox != nil {
		t.mu.Lock()
		alreadyAllowed := t.sessionApproved[chosen.name]
		t.mu.Unlock()
		if !alreadyAllowed {
			id, wait := t.toolbox.Approval()
			_ = t.emit("confirm", map[string]any{
				"id":           id,
				"call":         callID,
				"kind":         "tool",
				"name":         chosen.name,
				"label":        chosen.label,
				"subject":      subject,
				"consequence":  assistantConsequences[chosen.name],
				"arguments":    input,
				"allowSession": true,
			})
			ans := wait(ctx)
			_ = t.emit("confirmed", map[string]any{"id": id, "approved": ans.Approved, "scope": ans.Scope})
			if !ans.Approved {
				report("declined", "")
				return "用户没有同意，这一步没有执行。不要再次尝试，除非用户明确要求。", true
			}
			if ans.Scope == "session" {
				t.mu.Lock()
				t.sessionApproved[chosen.name] = true
				t.mu.Unlock()
			}
		}
	}

	report("running", "")
	// Interactive ask_user waits for human input (up to 30m); do not cap it with the 90s regular tool timeout.
	toolCtx := ctx
	var cancel context.CancelFunc
	if chosen.name != "ask_user" {
		toolCtx, cancel = context.WithTimeout(ctx, 90*time.Second)
		defer cancel()
	}

	var output string
	failed := false
	if chosen.mcp {
		output, failed = t.toolbox.Call(toolCtx, chosen.name, json.RawMessage(raw))
	} else {
		cfg := t.backend.options.Config.Snapshot()
		value, err := chosen.run(toolCtx, cfg, input)
		if err != nil {
			failed, output = true, "查询失败"
			var fault *api.Fault
			if errors.As(err, &fault) {
				output = fault.Message
			}
		} else if encoded, err := json.Marshal(value); err != nil {
			failed, output = true, "结果无法编码"
		} else {
			output = string(encoded)
		}
	}
	if failed {
		report("failed", output)
		return output, true
	}
	report("done", output)
	t.refreshKnownEntities(ctx, chosen.name)
	if !chosen.readOnly && chosen.name != "lgmon_call" {
		_ = t.emit("change", map[string]any{"id": callID, "name": chosen.name, "label": displayLabel, "subject": subject, "href": href})
	}
	if widget := buildAutoWidget(callID, chosen.name, input, output, t.lang); widget != nil {
		_ = t.emit("widget", widget)
	}
	if len(output) > assistantResultLimit {
		return "结果超过了一次能读取的大小，没有返回任何内容。请用 q、state、limit、LIMIT 或更短的时间范围缩小查询后重试。", true
	}
	return output, false
}

// refreshKnownEntities updates the turn's monitor/board ID maps right after mutating calls
// so an immediate open_page or control_ui targeting a newly created monitor/board succeeds.
func (t *assistantTurn) refreshKnownEntities(ctx context.Context, toolName string) {
	switch toolName {
	case "add_monitor", "edit_monitor", "remove_monitor", "create_board", "update_board", "delete_board":
		cfg := t.backend.options.Config.Snapshot()
		monitors, errM := t.backend.monitors(ctx, cfg)
		boards, errB := t.backend.boardList(ctx, cfg)
		t.mu.Lock()
		if errM == nil {
			nextM := make(map[string]string, len(monitors))
			for _, m := range monitors {
				nextM[m.ID] = m.Name
			}
			t.monitors = nextM
		}
		if errB == nil {
			nextB := make(map[string]string, len(boards))
			for _, board := range boards {
				nextB[board.ID] = board.Name
			}
			t.boards = nextB
		}
		t.mu.Unlock()
	}
}

// summarizeToolStat extracts a compact item/row count from full untruncated JSON tool output
// so large payloads (such as list_monitors with heartbeat history) still show crisp counts in the rail.
func summarizeToolStat(name, raw string, lang ...string) string {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" || (trimmed[0] != '[' && trimmed[0] != '{') {
		return ""
	}
	en := len(lang) > 0 && lang[0] == "en"
	var parsed any
	if json.Unmarshal([]byte(trimmed), &parsed) != nil {
		return ""
	}
	switch v := parsed.(type) {
	case []any:
		switch name {
		case "list_boards":
			if en {
				return fmt.Sprintf("%d boards", len(v))
			}
			return fmt.Sprintf("%d 个面板", len(v))
		case "list_monitors":
			down := 0
			for _, rawItem := range v {
				if obj, ok := rawItem.(map[string]any); ok {
					st, _ := obj["overall"].(string)
					if st == "" {
						st, _ = obj["state"].(string)
					}
					if st == "down" {
						down++
					}
				}
			}
			if en {
				if down > 0 {
					return fmt.Sprintf("%d svcs · %d down", len(v), down)
				}
				return fmt.Sprintf("%d svcs", len(v))
			}
			if down > 0 {
				return fmt.Sprintf("%d 项 · %d 异常", len(v), down)
			}
			return fmt.Sprintf("%d 项正常", len(v))
		case "list_alerts":
			if en {
				return fmt.Sprintf("%d alerts", len(v))
			}
			return fmt.Sprintf("%d 条告警", len(v))
		case "list_devices":
			if en {
				return fmt.Sprintf("%d hosts", len(v))
			}
			return fmt.Sprintf("%d 台设备", len(v))
		case "list_dashboards":
			if en {
				return fmt.Sprintf("%d views", len(v))
			}
			return fmt.Sprintf("%d 个视图", len(v))
		case "list_templates":
			if en {
				return fmt.Sprintf("%d templates", len(v))
			}
			return fmt.Sprintf("%d 个模板", len(v))
		case "list_job_days":
			if en {
				return fmt.Sprintf("%d days", len(v))
			}
			return fmt.Sprintf("%d 天记录", len(v))
		case "list_service_operations":
			if en {
				return fmt.Sprintf("%d ops", len(v))
			}
			return fmt.Sprintf("%d 项操作", len(v))
		case "list_rule_errors":
			if en {
				return fmt.Sprintf("%d errors", len(v))
			}
			return fmt.Sprintf("%d 条异常", len(v))
		default:
			if en {
				return fmt.Sprintf("%d items", len(v))
			}
			return fmt.Sprintf("%d 项", len(v))
		}
	case map[string]any:
		if name == "get_target_history" {
			if probes, ok := v["probes"].([]any); ok && len(probes) > 0 {
				if en {
					return fmt.Sprintf("%d probes", len(probes))
				}
				return fmt.Sprintf("%d 条探测", len(probes))
			}
			if status, ok := v["status"].([]any); ok && len(status) > 0 {
				if en {
					return fmt.Sprintf("%d states", len(status))
				}
				return fmt.Sprintf("%d 条状态", len(status))
			}
			if procs, ok := v["processes"].([]any); ok {
				if en {
					return fmt.Sprintf("%d samples", len(procs))
				}
				return fmt.Sprintf("%d 条采样", len(procs))
			}
			return ""
		}
		if name == "get_storage" {
			if total, ok := v["totalBytes"].(float64); ok && total > 0 {
				return fmt.Sprintf("%.1f MB", total/(1024*1024))
			}
		}
		if name == "search_help" {
			if passages, ok := v["passages"].([]any); ok {
				if en {
					return fmt.Sprintf("%d hits", len(passages))
				}
				return fmt.Sprintf("%d 条命中", len(passages))
			}
		}
		if name == "feishu_list_chats" {
			if chats, ok := v["chats"].([]any); ok {
				if en {
					return fmt.Sprintf("%d chats", len(chats))
				}
				return fmt.Sprintf("%d 个群", len(chats))
			}
		}
		if name == "test_rule" {
			if trig, ok := v["triggers"].([]any); ok {
				if en {
					return fmt.Sprintf("%d triggers", len(trig))
				}
				return fmt.Sprintf("触发 %d 次", len(trig))
			}
		}
		if name == "ask_user" {
			if answered, ok := v["answered"].(bool); ok {
				if answered {
					if en {
						return "Answered"
					}
					return "已回答"
				}
				if timedOut, _ := v["timedOut"].(bool); timedOut {
					if en {
						return "Timed out"
					}
					return "已超时"
				}
				if en {
					return "Skipped"
				}
				return "已跳过"
			}
		}
		if rows, ok := v["rows"].([]any); ok {
			if en {
				return fmt.Sprintf("%d rows", len(rows))
			}
			return fmt.Sprintf("%d 行", len(rows))
		}
		if items, ok := v["items"].([]any); ok {
			if en {
				return fmt.Sprintf("%d items", len(items))
			}
			return fmt.Sprintf("%d 项", len(items))
		}
		if archives, ok := v["archives"].([]any); ok {
			if en {
				return fmt.Sprintf("%d archives", len(archives))
			}
			return fmt.Sprintf("%d 个归档", len(archives))
		}
		if tools, ok := v["tools"].([]any); ok {
			if en {
				return fmt.Sprintf("%d tools", len(tools))
			}
			return fmt.Sprintf("%d 个工具", len(tools))
		}
		if procs, ok := v["processes"].([]any); ok {
			if en {
				return fmt.Sprintf("%d procs", len(procs))
			}
			return fmt.Sprintf("%d 个进程", len(procs))
		}
		if cols, ok := v["collectors"].([]any); ok {
			if en {
				return fmt.Sprintf("%d hosts", len(cols))
			}
			return fmt.Sprintf("%d 台采集器", len(cols))
		}
	}
	return ""
}

// ModelOffer and ForwardChat are retained to satisfy the LANAssistant interface cleanly;
// local Codex CLI execution is never forwarded across LAN peers.
func (b *APIBackend) ModelOffer(_ context.Context) (string, bool) {
	return "", false
}

func (b *APIBackend) ForwardChat(_ context.Context, _ []byte, _ http.ResponseWriter) error {
	return &api.Fault{Status: 404, Code: "assistant_not_shared", Message: "波西米亚已切换为本机 Codex CLI 模式，不再通过内网共享云端模型"}
}

func sandboxRank(mode string) int {
	switch mode {
	case "read-only":
		return 0
	case "workspace-write":
		return 1
	case "danger-full-access":
		return 2
	default:
		return 1
	}
}

func approvalRank(policy string) int {
	switch policy {
	case "untrusted":
		return 0
	case "on-request":
		return 1
	case "never":
		return 2
	default:
		return 1
	}
}

// Ensure slices import stays used when needed.
var _ = slices.Contains[[]string, string]
