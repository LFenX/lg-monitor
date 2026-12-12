// Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor

package codex

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

type codexProcess interface {
	Stdin() io.WriteCloser
	Stdout() io.ReadCloser
	Stderr() io.ReadCloser
	Wait() error
	Close()
}

// NativeRuntime talks to the local Codex CLI via `codex app-server --stdio`.
type NativeRuntime struct {
	discover func(binaryPath, codexHome string) (ResolvedInvocation, bool)
	spawner  func(ctx context.Context, inv ResolvedInvocation, args []string, cfg LaunchConfig) (codexProcess, error)
}

func NewNativeRuntime() *NativeRuntime { return &NativeRuntime{} }

func (r *NativeRuntime) resolve(binaryPath, codexHome string) (ResolvedInvocation, bool) {
	if r != nil && r.discover != nil {
		return r.discover(binaryPath, codexHome)
	}
	return DiscoverBinary(binaryPath, codexHome)
}

func (r *NativeRuntime) spawn(ctx context.Context, inv ResolvedInvocation, args []string, cfg LaunchConfig) (codexProcess, error) {
	if r != nil && r.spawner != nil {
		return r.spawner(ctx, inv, args, cfg)
	}
	return spawnCodexProcess(ctx, inv, args, cfg)
}

type rpcMessage struct {
	JSONRPC string          `json:"jsonrpc,omitempty"`
	ID      json.RawMessage `json:"id,omitempty"`
	Method  string          `json:"method,omitempty"`
	Params  json.RawMessage `json:"params,omitempty"`
	Result  json.RawMessage `json:"result,omitempty"`
	Error   *rpcError       `json:"error,omitempty"`
}

type rpcError struct {
	Code    int    `json:"code"`
	Message string `json:"message"`
}

type rpcConn struct {
	proc     codexProcess
	writeMu  sync.Mutex
	nextID   atomic.Int64
	pendingM sync.Mutex
	pending  map[string]chan rpcMessage
	stderr   strings.Builder
	stderrMu sync.Mutex
}

func (r *NativeRuntime) startAppServer(ctx context.Context, cfg LaunchConfig) (*rpcConn, ResolvedInvocation, error) {
	inv, ok := r.resolve(cfg.BinaryPath, cfg.CodexHome)
	if !ok {
		return nil, ResolvedInvocation{}, fmt.Errorf("未在本机检测到 Codex CLI；请先安装并登录 Codex，或把接入提示词粘贴给本机 Codex 自动配置")
	}
	// Disable third-party user hooks (such as wakatime) so non-interactive app-server turns never stall waiting on hooks.
	args := []string{"app-server", "--stdio", "--disable", "hooks"}
	proc, err := r.spawn(ctx, inv, args, cfg)
	if err != nil {
		return nil, inv, err
	}
	conn := &rpcConn{
		proc:    proc,
		pending: map[string]chan rpcMessage{},
	}
	go func() {
		buf := make([]byte, 4096)
		for {
			n, rerr := proc.Stderr().Read(buf)
			if n > 0 {
				conn.stderrMu.Lock()
				if conn.stderr.Len() < 8192 {
					conn.stderr.Write(buf[:n])
				}
				conn.stderrMu.Unlock()
			}
			if rerr != nil {
				return
			}
		}
	}()
	return conn, inv, nil
}

func (c *rpcConn) close() {
	c.proc.Close()
}

func (c *rpcConn) stderrText() string {
	c.stderrMu.Lock()
	defer c.stderrMu.Unlock()
	return strings.TrimSpace(c.stderr.String())
}

func (c *rpcConn) sendJSON(v any) error {
	data, err := json.Marshal(v)
	if err != nil {
		return err
	}
	data = append(data, '\n')
	c.writeMu.Lock()
	defer c.writeMu.Unlock()
	_, err = c.proc.Stdin().Write(data)
	return err
}

func (c *rpcConn) notify(method string, params any) error {
	if params == nil {
		params = map[string]any{}
	}
	return c.sendJSON(map[string]any{"jsonrpc": "2.0", "method": method, "params": params})
}

func (c *rpcConn) respond(id json.RawMessage, result any) error {
	return c.sendJSON(map[string]any{"jsonrpc": "2.0", "id": id, "result": result})
}

func (c *rpcConn) call(ctx context.Context, method string, params any) (json.RawMessage, error) {
	id := c.nextID.Add(1)
	key := fmt.Sprint(id)
	ch := make(chan rpcMessage, 1)
	c.pendingM.Lock()
	c.pending[key] = ch
	c.pendingM.Unlock()
	defer func() {
		c.pendingM.Lock()
		delete(c.pending, key)
		c.pendingM.Unlock()
	}()
	if params == nil {
		params = map[string]any{}
	}
	if err := c.sendJSON(map[string]any{"jsonrpc": "2.0", "id": id, "method": method, "params": params}); err != nil {
		return nil, err
	}
	select {
	case msg, ok := <-ch:
		if !ok {
			if detail := c.stderrText(); detail != "" {
				return nil, fmt.Errorf("Codex 进程提前退出：%s", compactErr(detail))
			}
			return nil, fmt.Errorf("Codex 进程意外中断")
		}
		if msg.Error != nil {
			return nil, fmt.Errorf("Codex 返回错误（%d）：%s", msg.Error.Code, msg.Error.Message)
		}
		return msg.Result, nil
	case <-ctx.Done():
		return nil, ctx.Err()
	}
}

func (c *rpcConn) failPending() {
	c.pendingM.Lock()
	for k, ch := range c.pending {
		close(ch)
		delete(c.pending, k)
	}
	c.pendingM.Unlock()
}

func (c *rpcConn) dispatch(msg rpcMessage) bool {
	if len(msg.ID) > 0 && msg.Method == "" {
		key := strings.TrimSpace(string(msg.ID))
		c.pendingM.Lock()
		ch, ok := c.pending[key]
		if ok {
			delete(c.pending, key)
		}
		c.pendingM.Unlock()
		if ok {
			ch <- msg
			close(ch)
		}
		return true
	}
	return false
}

func compactErr(text string) string {
	lines := strings.Split(strings.ReplaceAll(text, "\r\n", "\n"), "\n")
	for i := len(lines) - 1; i >= 0; i-- {
		line := strings.TrimSpace(lines[i])
		if line != "" && !strings.Contains(line, "rmcp::transport::worker") {
			if len(line) > 220 {
				return line[:220] + "…"
			}
			return line
		}
	}
	if len(text) > 220 {
		return text[:220] + "…"
	}
	return text
}

// Probe performs a fast app-server handshake to check Codex CLI version, login status, and available models.
func (r *NativeRuntime) Probe(ctx context.Context, cfg LaunchConfig) (ProbeResult, error) {
	probeCtx, cancel := context.WithTimeout(ctx, 18*time.Second)
	defer cancel()

	inv, ok := r.resolve(cfg.BinaryPath, cfg.CodexHome)
	if !ok {
		return ProbeResult{
			Installed: false,
			CodexHome: DiscoverCodexHome(cfg.CodexHome),
			Problem:   "未在本机找到 Codex CLI。请先安装并登录 Codex，或将接入提示词粘贴给本机 Codex 自动配置。",
		}, nil
	}
	result := ProbeResult{
		Installed:  true,
		BinaryPath: inv.Display,
		CodexHome:  DiscoverCodexHome(cfg.CodexHome),
	}
	result.DefaultModel, result.DefaultEffort = ReadConfigDefaults(result.CodexHome)

	conn, _, err := r.startAppServer(probeCtx, LaunchConfig{
		BinaryPath: inv.Display,
		CodexHome:  result.CodexHome,
		WorkDir:    cfg.WorkDir,
		Proxy:      cfg.Proxy,
	})
	if err != nil {
		result.Problem = err.Error()
		return result, nil
	}
	defer conn.close()

	readDone := make(chan struct{})
	go func() {
		defer close(readDone)
		defer conn.failPending()
		sc := bufio.NewScanner(conn.proc.Stdout())
		sc.Buffer(make([]byte, 0, 64*1024), 4*1024*1024)
		for sc.Scan() {
			var msg rpcMessage
			if json.Unmarshal(sc.Bytes(), &msg) == nil {
				conn.dispatch(msg)
			}
		}
	}()

	initRaw, err := conn.call(probeCtx, "initialize", map[string]any{
		"clientInfo":   map[string]any{"name": "lgmon-bohemia", "version": "1.0.0"},
		"capabilities": map[string]any{"experimentalApi": true},
	})
	if err != nil {
		result.Problem = "无法连接到本机 Codex app-server：" + err.Error()
		return result, nil
	}
	var initRes struct {
		UserAgent string `json:"userAgent"`
		CodexHome string `json:"codexHome"`
	}
	if json.Unmarshal(initRaw, &initRes) == nil {
		if v := ParseVersion(initRes.UserAgent); v != "" {
			result.Version = v
		}
		if initRes.CodexHome != "" {
			result.CodexHome = initRes.CodexHome
		}
	}
	_ = conn.notify("initialized", nil)

	if accRaw, err := conn.call(probeCtx, "account/read", map[string]any{}); err == nil {
		var accRes struct {
			Account *struct {
				Type     string `json:"type"`
				Email    string `json:"email"`
				PlanType string `json:"planType"`
			} `json:"account"`
			RequiresOpenaiAuth bool `json:"requiresOpenaiAuth"`
		}
		if json.Unmarshal(accRaw, &accRes) == nil {
			if accRes.Account != nil {
				result.LoggedIn = true
				result.AuthMode = accRes.Account.Type
				switch accRes.Account.Type {
				case "chatgpt":
					if accRes.Account.PlanType != "" {
						result.Account = "ChatGPT (" + accRes.Account.PlanType + ")"
					} else {
						result.Account = "ChatGPT"
					}
					if accRes.Account.Email != "" {
						result.Account = accRes.Account.Email + " · " + result.Account
					}
				case "apiKey":
					result.Account = "OpenAI API Key"
				default:
					result.Account = accRes.Account.Type
				}
			} else if !accRes.RequiresOpenaiAuth {
				result.LoggedIn = true
				result.AuthMode = "custom"
				result.Account = "自定义 Provider"
			}
		}
	}

	if modelsRaw, err := conn.call(probeCtx, "model/list", map[string]any{}); err == nil {
		var listRes struct {
			Data []struct {
				ID                      string `json:"id"`
				Model                   string `json:"model"`
				DisplayName             string `json:"displayName"`
				Description             string `json:"description"`
				Hidden                  bool   `json:"hidden"`
				IsDefault               bool   `json:"isDefault"`
				DefaultReasoningEffort  string `json:"defaultReasoningEffort"`
				SupportedReasoningLevel []struct {
					ReasoningEffort string `json:"reasoningEffort"`
				} `json:"supportedReasoningEfforts"`
			} `json:"data"`
		}
		if json.Unmarshal(modelsRaw, &listRes) == nil {
			for _, m := range listRes.Data {
				if m.Hidden {
					continue
				}
				id := m.Model
				if id == "" {
					id = m.ID
				}
				if id == "" {
					continue
				}
				var efforts []string
				for _, e := range m.SupportedReasoningLevel {
					if e.ReasoningEffort != "" {
						efforts = append(efforts, e.ReasoningEffort)
					}
				}
				info := ModelInfo{
					ID:            id,
					DisplayName:   m.DisplayName,
					Description:   m.Description,
					DefaultEffort: m.DefaultReasoningEffort,
					Efforts:       efforts,
					IsDefault:     m.IsDefault,
				}
				result.Models = append(result.Models, info)
				if m.IsDefault && result.DefaultModel == "" {
					result.DefaultModel = id
				}
				if m.IsDefault && result.DefaultEffort == "" {
					result.DefaultEffort = m.DefaultReasoningEffort
				}
			}
		}
	}
	if !result.LoggedIn {
		result.Problem = "已检测到本机 Codex CLI，但尚未登录账号。请在本机终端运行 codex login 登录后重试。"
	}
	return result, nil
}

// RunTurn runs one full streaming Bohemia turn against local `codex app-server --stdio`.
func (r *NativeRuntime) RunTurn(ctx context.Context, req TurnRequest, cb Callbacks) error {
	conn, _, err := r.startAppServer(ctx, req.Launch)
	if err != nil {
		return err
	}
	defer conn.close()

	turnDone := make(chan error, 1)
	finishTurn := func(err error) {
		select {
		case turnDone <- err:
		default:
		}
	}

	var (
		stateMu          sync.Mutex
		activeThreadID   string
		activeTurnID     string
		itemPhases       = map[string]string{}
		itemStreamedText = map[string]bool{}
		cmdCommands      = map[string]string{}
		cmdCwds          = map[string]string{}
		cmdActions       = map[string]string{}
		lastErrorMsg     string
		wg               sync.WaitGroup
	)

	// Start stdout reader loop handling responses, notifications, and server requests.
	go func() {
		defer conn.failPending()
		sc := bufio.NewScanner(conn.proc.Stdout())
		sc.Buffer(make([]byte, 0, 64*1024), 8*1024*1024)
		for sc.Scan() {
			line := sc.Bytes()
			var msg rpcMessage
			if err := json.Unmarshal(line, &msg); err != nil {
				continue
			}
			if conn.dispatch(msg) {
				continue
			}
			// Server-initiated request (has both method and id): handle in goroutine so stdout never blocks.
			if msg.Method != "" && len(msg.ID) > 0 {
				reqID := append(json.RawMessage(nil), msg.ID...)
				method := msg.Method
				params := append(json.RawMessage(nil), msg.Params...)
				wg.Add(1)
				go func() {
					defer wg.Done()
					handleServerRequest(ctx, conn, reqID, method, params, cb)
				}()
				continue
			}
			// Notification
			if msg.Method == "" {
				continue
			}
			switch msg.Method {
			case "item/started":
				handleItemLifecycle(msg.Params, true, &stateMu, itemPhases, itemStreamedText, cmdCommands, cmdCwds, cmdActions, cb)
			case "item/completed":
				handleItemLifecycle(msg.Params, false, &stateMu, itemPhases, itemStreamedText, cmdCommands, cmdCwds, cmdActions, cb)
			case "item/agentMessage/delta":
				var p struct {
					ItemID string `json:"itemId"`
					Delta  string `json:"delta"`
				}
				if json.Unmarshal(msg.Params, &p) == nil && p.Delta != "" {
					stateMu.Lock()
					phase := itemPhases[p.ItemID]
					itemStreamedText[p.ItemID] = true
					stateMu.Unlock()
					if phase == "commentary" {
						if cb.OnCommentary != nil {
							_ = cb.OnCommentary(p.ItemID, p.Delta, "", "running")
						}
					} else if cb.OnTextDelta != nil {
						_ = cb.OnTextDelta(p.ItemID, p.Delta)
					}
				}
			case "item/reasoning/summaryTextDelta", "item/reasoning/textDelta":
				var p struct {
					ItemID string `json:"itemId"`
					Delta  string `json:"delta"`
				}
				if json.Unmarshal(msg.Params, &p) == nil && p.Delta != "" && cb.OnReasoning != nil {
					_ = cb.OnReasoning(p.ItemID, p.Delta, "", "running")
				}
			case "item/commandExecution/outputDelta":
				var p struct {
					ItemID string `json:"itemId"`
					Delta  string `json:"delta"`
				}
				if json.Unmarshal(msg.Params, &p) == nil && p.Delta != "" && cb.OnCommand != nil {
					stateMu.Lock()
					cmd := cmdCommands[p.ItemID]
					cwd := cmdCwds[p.ItemID]
					kind := cmdActions[p.ItemID]
					stateMu.Unlock()
					_ = cb.OnCommand(CommandEvent{
						ID:             p.ItemID,
						Command:        cmd,
						DisplayCommand: PrettifyCommand(cmd),
						ActionKind:     kind,
						Cwd:            cwd,
						OutputDelta:    p.Delta,
						State:          "running",
					})
				}
			case "turn/plan/updated":
				var p struct {
					Explanation string     `json:"explanation"`
					Plan        []PlanStep `json:"plan"`
				}
				if json.Unmarshal(msg.Params, &p) == nil && cb.OnPlan != nil {
					_ = cb.OnPlan(PlanEvent{Explanation: p.Explanation, Steps: p.Plan})
				}
			case "thread/tokenUsage/updated":
				var p struct {
					TokenUsage struct {
						ModelContextWindow int64 `json:"modelContextWindow"`
						Total              struct {
							InputTokens           int64 `json:"inputTokens"`
							CachedInputTokens     int64 `json:"cachedInputTokens"`
							OutputTokens          int64 `json:"outputTokens"`
							ReasoningOutputTokens int64 `json:"reasoningOutputTokens"`
							TotalTokens           int64 `json:"totalTokens"`
						} `json:"total"`
					} `json:"tokenUsage"`
				}
				if json.Unmarshal(msg.Params, &p) == nil && cb.OnTokenUsage != nil {
					t := p.TokenUsage.Total
					_ = cb.OnTokenUsage(TokenUsage{
						InputTokens:       t.InputTokens,
						CachedInputTokens: t.CachedInputTokens,
						OutputTokens:      t.OutputTokens,
						ReasoningTokens:   t.ReasoningOutputTokens,
						TotalTokens:       t.TotalTokens,
						ContextWindow:     p.TokenUsage.ModelContextWindow,
					})
				}
			case "error":
				var p struct {
					Message string `json:"message"`
					Error   *struct {
						Message string `json:"message"`
					} `json:"error"`
				}
				if json.Unmarshal(msg.Params, &p) == nil {
					msgText := p.Message
					if msgText == "" && p.Error != nil {
						msgText = p.Error.Message
					}
					if msgText != "" {
						stateMu.Lock()
						lastErrorMsg = msgText
						stateMu.Unlock()
					}
				}
			case "turn/completed":
				var p struct {
					Turn struct {
						Status string `json:"status"`
						Error  *struct {
							Message string `json:"message"`
						} `json:"error"`
					} `json:"turn"`
				}
				_ = json.Unmarshal(msg.Params, &p)
				if p.Turn.Status == "failed" {
					errText := ""
					if p.Turn.Error != nil {
						errText = p.Turn.Error.Message
					}
					if errText == "" {
						stateMu.Lock()
						errText = lastErrorMsg
						stateMu.Unlock()
					}
					if errText == "" {
						errText = "Codex 本轮执行失败"
					}
					finishTurn(errors.New(errText))
				} else {
					finishTurn(nil)
				}
				return
			}
		}
		// EOF reached before turn/completed
		if err := sc.Err(); err != nil && !errors.Is(err, io.EOF) {
			finishTurn(fmt.Errorf("读取 Codex 输出失败：%w", err))
			return
		}
		stateMu.Lock()
		msg := lastErrorMsg
		stateMu.Unlock()
		if msg != "" {
			finishTurn(errors.New(msg))
			return
		}
		if detail := conn.stderrText(); detail != "" {
			finishTurn(fmt.Errorf("Codex 意外退出：%s", compactErr(detail)))
			return
		}
		finishTurn(fmt.Errorf("Codex 进程提前结束"))
	}()

	initCtx, initCancel := context.WithTimeout(ctx, 20*time.Second)
	defer initCancel()
	initRaw, err := conn.call(initCtx, "initialize", map[string]any{
		"clientInfo":   map[string]any{"name": "lgmon-bohemia", "version": "1.0.0"},
		"capabilities": map[string]any{"experimentalApi": true},
	})
	if err != nil {
		return fmt.Errorf("初始化本机 Codex 失败：%w", err)
	}
	version := ""
	var initRes struct {
		UserAgent string `json:"userAgent"`
	}
	if json.Unmarshal(initRaw, &initRes) == nil {
		version = ParseVersion(initRes.UserAgent)
	}
	if err := conn.notify("initialized", nil); err != nil {
		return err
	}

	dynamicTools := make([]map[string]any, 0, len(req.DynamicTools))
	for _, dt := range req.DynamicTools {
		schema := dt.InputSchema
		if schema == nil {
			schema = map[string]any{"type": "object", "properties": map[string]any{}}
		}
		dynamicTools = append(dynamicTools, map[string]any{
			"type":        "function",
			"name":        dt.Name,
			"description": dt.Description,
			"inputSchema": schema,
		})
	}

	cwd := DiscoverWorkDir(req.Launch.WorkDir, req.Launch.CodexHome)
	sandbox := req.Sandbox
	if sandbox == "" {
		sandbox = "workspace-write"
	}
	approval := req.ApprovalPolicy
	if approval == "" {
		approval = "on-request"
	}

	promptText := req.Prompt
	resumed := false
	var threadID string
	var resolvedModel string

	if req.ThreadID != "" {
		resumeParams := map[string]any{
			"threadId":              req.ThreadID,
			"cwd":                   cwd,
			"sandbox":               sandbox,
			"approvalPolicy":        approval,
			"developerInstructions": req.DeveloperInstructions,
		}
		if req.Model != "" {
			resumeParams["model"] = req.Model
		}
		if len(dynamicTools) > 0 {
			resumeParams["dynamicTools"] = dynamicTools
		}
		if resRaw, rerr := conn.call(initCtx, "thread/resume", resumeParams); rerr == nil {
			var res struct {
				Thread struct {
					ID string `json:"id"`
				} `json:"thread"`
				Model string `json:"model"`
			}
			if json.Unmarshal(resRaw, &res) == nil && res.Thread.ID != "" {
				threadID = res.Thread.ID
				resolvedModel = res.Model
				resumed = true
			}
		}
	}

	if !resumed {
		if req.ThreadID != "" && req.FallbackPrompt != "" {
			promptText = req.FallbackPrompt
		}
		startParams := map[string]any{
			"cwd":                   cwd,
			"sandbox":               sandbox,
			"approvalPolicy":        approval,
			"ephemeral":             false,
			"developerInstructions": req.DeveloperInstructions,
		}
		if req.Model != "" {
			startParams["model"] = req.Model
		}
		if len(dynamicTools) > 0 {
			startParams["dynamicTools"] = dynamicTools
		}
		resRaw, err := conn.call(initCtx, "thread/start", startParams)
		if err != nil {
			return fmt.Errorf("创建 Codex 对话线程失败：%w", err)
		}
		var res struct {
			Thread struct {
				ID string `json:"id"`
			} `json:"thread"`
			Model string `json:"model"`
		}
		if err := json.Unmarshal(resRaw, &res); err != nil || res.Thread.ID == "" {
			return fmt.Errorf("Codex 未返回有效的线程 ID")
		}
		threadID = res.Thread.ID
		resolvedModel = res.Model
	}
	if resolvedModel == "" {
		resolvedModel = req.Model
	}
	if resolvedModel == "" {
		resolvedModel, _ = ReadConfigDefaults(req.Launch.CodexHome)
	}
	stateMu.Lock()
	activeThreadID = threadID
	stateMu.Unlock()

	if cb.OnThreadReady != nil {
		if err := cb.OnThreadReady(threadID, version, resolvedModel); err != nil {
			return err
		}
	}

	turnParams := map[string]any{
		"threadId": threadID,
		"input": []map[string]any{
			{"type": "text", "text": promptText},
		},
	}
	if req.Model != "" {
		turnParams["model"] = req.Model
	}
	if req.ReasoningEffort != "" {
		turnParams["effort"] = req.ReasoningEffort
	}

	turnRaw, err := conn.call(initCtx, "turn/start", turnParams)
	if err != nil {
		return fmt.Errorf("启动 Codex 回答失败：%w", err)
	}
	var turnRes struct {
		Turn struct {
			ID string `json:"id"`
		} `json:"turn"`
	}
	if json.Unmarshal(turnRaw, &turnRes) == nil {
		stateMu.Lock()
		activeTurnID = turnRes.Turn.ID
		stateMu.Unlock()
	}

	select {
	case err := <-turnDone:
		wg.Wait()
		return err
	case <-ctx.Done():
		stateMu.Lock()
		tid, turnID := activeThreadID, activeTurnID
		stateMu.Unlock()
		if tid != "" && turnID != "" {
			_ = conn.notify("turn/interrupt", map[string]any{"threadId": tid, "turnId": turnID})
		}
		conn.close()
		wg.Wait()
		return ctx.Err()
	}
}

func handleServerRequest(ctx context.Context, conn *rpcConn, id json.RawMessage, method string, params json.RawMessage, cb Callbacks) {
	switch method {
	case "item/tool/call":
		var p struct {
			CallID    string          `json:"callId"`
			Tool      string          `json:"tool"`
			Arguments json.RawMessage `json:"arguments"`
		}
		if err := json.Unmarshal(params, &p); err != nil {
			_ = conn.respond(id, map[string]any{"success": false, "contentItems": []map[string]any{{"type": "inputText", "text": "invalid tool arguments"}}})
			return
		}
		res := DynamicToolResult{Output: "tool handler unavailable", Success: false}
		if cb.OnDynamicToolCall != nil {
			res = cb.OnDynamicToolCall(ctx, p.CallID, p.Tool, p.Arguments)
		}
		_ = conn.respond(id, map[string]any{
			"success": res.Success,
			"contentItems": []map[string]any{
				{"type": "inputText", "text": res.Output},
			},
		})
	case "item/commandExecution/requestApproval":
		var p struct {
			ItemID  string `json:"itemId"`
			Command string `json:"command"`
			Cwd     string `json:"cwd"`
			Reason  string `json:"reason"`
		}
		_ = json.Unmarshal(params, &p)
		decision := "decline"
		if cb.OnApproval != nil {
			ans := cb.OnApproval(ctx, ApprovalRequest{
				Kind:    "command",
				CallID:  p.ItemID,
				Command: PrettifyCommand(p.Command),
				Cwd:     p.Cwd,
				Reason:  p.Reason,
				Summary: "执行本机命令",
			})
			if ans.Approved {
				if ans.Scope == "session" {
					decision = "acceptForSession"
				} else {
					decision = "accept"
				}
			}
		}
		_ = conn.respond(id, map[string]any{"decision": decision})
	case "execCommandApproval":
		var p struct {
			CallID  string   `json:"callId"`
			Command []string `json:"command"`
			Cwd     string   `json:"cwd"`
			Reason  string   `json:"reason"`
		}
		_ = json.Unmarshal(params, &p)
		decision := "denied"
		if cb.OnApproval != nil {
			ans := cb.OnApproval(ctx, ApprovalRequest{
				Kind:    "command",
				CallID:  p.CallID,
				Command: PrettifyCommand(strings.Join(p.Command, " ")),
				Cwd:     p.Cwd,
				Reason:  p.Reason,
				Summary: "执行本机命令",
			})
			if ans.Approved {
				if ans.Scope == "session" {
					decision = "approved_for_session"
				} else {
					decision = "approved"
				}
			}
		}
		_ = conn.respond(id, map[string]any{"decision": decision})
	case "item/fileChange/requestApproval":
		var p struct {
			ItemID    string `json:"itemId"`
			Reason    string `json:"reason"`
			GrantRoot string `json:"grantRoot"`
		}
		_ = json.Unmarshal(params, &p)
		decision := "decline"
		if cb.OnApproval != nil {
			ans := cb.OnApproval(ctx, ApprovalRequest{
				Kind:    "file_change",
				CallID:  p.ItemID,
				Cwd:     p.GrantRoot,
				Reason:  p.Reason,
				Summary: "修改本机文件",
			})
			if ans.Approved {
				if ans.Scope == "session" {
					decision = "acceptForSession"
				} else {
					decision = "accept"
				}
			}
		}
		_ = conn.respond(id, map[string]any{"decision": decision})
	case "applyPatchApproval":
		var p struct {
			CallID    string `json:"callId"`
			Reason    string `json:"reason"`
			GrantRoot string `json:"grantRoot"`
		}
		_ = json.Unmarshal(params, &p)
		decision := "denied"
		if cb.OnApproval != nil {
			ans := cb.OnApproval(ctx, ApprovalRequest{
				Kind:    "file_change",
				CallID:  p.CallID,
				Cwd:     p.GrantRoot,
				Reason:  p.Reason,
				Summary: "修改本机文件",
			})
			if ans.Approved {
				if ans.Scope == "session" {
					decision = "approved_for_session"
				} else {
					decision = "approved"
				}
			}
		}
		_ = conn.respond(id, map[string]any{"decision": decision})
	case "item/permissions/requestApproval":
		var p struct {
			ItemID      string          `json:"itemId"`
			Reason      string          `json:"reason"`
			Permissions json.RawMessage `json:"permissions"`
		}
		_ = json.Unmarshal(params, &p)
		granted := json.RawMessage(`{}`)
		scope := "turn"
		if cb.OnApproval != nil {
			ans := cb.OnApproval(ctx, ApprovalRequest{
				Kind:    "permissions",
				CallID:  p.ItemID,
				Reason:  p.Reason,
				Summary: "申请额外本机权限",
			})
			if ans.Approved {
				if len(p.Permissions) > 0 {
					granted = p.Permissions
				}
				if ans.Scope == "session" {
					scope = "session"
				}
			}
		}
		_ = conn.respond(id, map[string]any{"permissions": granted, "scope": scope})
	default:
		_ = conn.respond(id, map[string]any{})
	}
}

func handleItemLifecycle(
	params json.RawMessage,
	started bool,
	mu *sync.Mutex,
	itemPhases map[string]string,
	itemStreamedText map[string]bool,
	cmdCommands map[string]string,
	cmdCwds map[string]string,
	cmdActions map[string]string,
	cb Callbacks,
) {
	var wrap struct {
		Item json.RawMessage `json:"item"`
	}
	if json.Unmarshal(params, &wrap) != nil || len(wrap.Item) == 0 {
		return
	}
	var head struct {
		ID   string `json:"id"`
		Type string `json:"type"`
	}
	if json.Unmarshal(wrap.Item, &head) != nil {
		return
	}
	switch head.Type {
	case "agentMessage":
		var item struct {
			ID    string `json:"id"`
			Text  string `json:"text"`
			Phase string `json:"phase"`
		}
		if json.Unmarshal(wrap.Item, &item) != nil {
			return
		}
		mu.Lock()
		if item.Phase != "" {
			itemPhases[item.ID] = item.Phase
		}
		phase := itemPhases[item.ID]
		streamed := itemStreamedText[item.ID]
		mu.Unlock()
		if phase == "commentary" {
			if cb.OnCommentary != nil {
				state := "running"
				if !started {
					state = "done"
				}
				_ = cb.OnCommentary(item.ID, "", item.Text, state)
			}
		} else if !started && !streamed && item.Text != "" && cb.OnTextDelta != nil {
			_ = cb.OnTextDelta(item.ID, item.Text)
		}
	case "reasoning":
		var item struct {
			ID      string   `json:"id"`
			Summary []string `json:"summary"`
			Content []string `json:"content"`
		}
		if json.Unmarshal(wrap.Item, &item) != nil || cb.OnReasoning == nil {
			return
		}
		text := strings.TrimSpace(strings.Join(item.Summary, "\n"))
		if text == "" {
			text = strings.TrimSpace(strings.Join(item.Content, "\n"))
		}
		state := "running"
		if !started {
			state = "done"
		}
		_ = cb.OnReasoning(item.ID, "", text, state)
	case "commandExecution":
		var item struct {
			ID               string `json:"id"`
			Command          string `json:"command"`
			Cwd              string `json:"cwd"`
			Status           string `json:"status"`
			AggregatedOutput string `json:"aggregatedOutput"`
			ExitCode         *int   `json:"exitCode"`
			DurationMs       int64  `json:"durationMs"`
			CommandActions   []struct {
				Type string `json:"type"`
			} `json:"commandActions"`
		}
		if json.Unmarshal(wrap.Item, &item) != nil || cb.OnCommand == nil {
			return
		}
		actionKind := "shell"
		if len(item.CommandActions) > 0 {
			switch item.CommandActions[0].Type {
			case "read":
				actionKind = "read"
			case "search":
				actionKind = "search"
			case "listFiles":
				actionKind = "list"
			}
		}
		mu.Lock()
		cmdCommands[item.ID] = item.Command
		cmdCwds[item.ID] = item.Cwd
		cmdActions[item.ID] = actionKind
		mu.Unlock()
		state := mapCodexStatus(item.Status, started)
		_ = cb.OnCommand(CommandEvent{
			ID:             item.ID,
			Command:        item.Command,
			DisplayCommand: PrettifyCommand(item.Command),
			ActionKind:     actionKind,
			Cwd:            item.Cwd,
			Output:         item.AggregatedOutput,
			ExitCode:       item.ExitCode,
			DurationMs:     item.DurationMs,
			State:          state,
		})
	case "fileChange":
		var item struct {
			ID      string `json:"id"`
			Status  string `json:"status"`
			Changes []struct {
				Path string          `json:"path"`
				Kind json.RawMessage `json:"kind"`
				Diff string          `json:"diff"`
			} `json:"changes"`
		}
		if json.Unmarshal(wrap.Item, &item) != nil || cb.OnFileChange == nil {
			return
		}
		entries := make([]FileChangeEntry, 0, len(item.Changes))
		for _, ch := range item.Changes {
			kindStr := "update"
			var plain string
			if json.Unmarshal(ch.Kind, &plain) == nil && plain != "" {
				kindStr = plain
			} else {
				var obj struct {
					Type string `json:"type"`
				}
				if json.Unmarshal(ch.Kind, &obj) == nil && obj.Type != "" {
					kindStr = obj.Type
				}
			}
			entries = append(entries, FileChangeEntry{Path: ch.Path, Kind: kindStr, Diff: ch.Diff})
		}
		_ = cb.OnFileChange(FileChangeEvent{
			ID:      item.ID,
			Changes: entries,
			State:   mapCodexStatus(item.Status, started),
		})
	case "mcpToolCall":
		var item struct {
			ID         string          `json:"id"`
			Server     string          `json:"server"`
			Tool       string          `json:"tool"`
			Arguments  json.RawMessage `json:"arguments"`
			Status     string          `json:"status"`
			DurationMs int64           `json:"durationMs"`
			Result     json.RawMessage `json:"result"`
			Error      *struct {
				Message string `json:"message"`
			} `json:"error"`
		}
		if json.Unmarshal(wrap.Item, &item) != nil || cb.OnMCPTool == nil {
			return
		}
		output := ""
		if item.Error != nil && item.Error.Message != "" {
			output = item.Error.Message
		} else if len(item.Result) > 0 && string(item.Result) != "null" {
			output = string(item.Result)
		}
		_ = cb.OnMCPTool(MCPToolEvent{
			ID:         item.ID,
			Server:     item.Server,
			Tool:       item.Tool,
			Arguments:  string(item.Arguments),
			Output:     output,
			DurationMs: item.DurationMs,
			State:      mapCodexStatus(item.Status, started),
		})
	case "webSearch":
		var item struct {
			ID    string `json:"id"`
			Query string `json:"query"`
		}
		if json.Unmarshal(wrap.Item, &item) != nil || cb.OnWebSearch == nil {
			return
		}
		state := "running"
		if !started {
			state = "done"
		}
		_ = cb.OnWebSearch(item.ID, item.Query, state)
	}
}

func mapCodexStatus(status string, started bool) string {
	switch status {
	case "inProgress", "in_progress":
		return "running"
	case "completed":
		return "done"
	case "failed":
		return "failed"
	case "declined":
		return "declined"
	default:
		if started {
			return "running"
		}
		return "done"
	}
}
