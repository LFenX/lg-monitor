// Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor

package codex

import (
	"bufio"
	"context"
	"encoding/json"
	"io"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"testing"
)

func TestParseVersionAndPrettifyCommand(t *testing.T) {
	if got := ParseVersion("codex_cli_rs/0.177.1 (Windows 11; x86_64)"); got != "0.177.1" {
		t.Fatalf("ParseVersion = %q", got)
	}
	if got := ParseVersion("codex-cli v0.172.0"); got != "0.172.0" {
		t.Fatalf("ParseVersion = %q", got)
	}
	if got := PrettifyCommand(`powershell.exe -NoProfile -Command "Get-Process | Select -First 5"`); got != "Get-Process | Select -First 5" {
		t.Fatalf("PrettifyCommand ps = %q", got)
	}
	if got := PrettifyCommand(`/bin/bash -lc 'ps aux | head -n 5'`); got != "ps aux | head -n 5" {
		t.Fatalf("PrettifyCommand bash = %q", got)
	}
	if got := PrettifyCommand(`cmd.exe /c dir`); got != "dir" {
		t.Fatalf("PrettifyCommand cmd = %q", got)
	}
}

func TestReadConfigDefaultsAndExplicitDiscovery(t *testing.T) {
	home := t.TempDir()
	bin := filepath.Join(home, "fake-codex")
	if runtime.GOOS == "windows" {
		bin += ".exe"
	}
	if err := os.WriteFile(bin, []byte("stub"), 0o755); err != nil {
		t.Fatal(err)
	}
	toml := "# comment\nmodel = \"gpt-6.3-astra\"\nmodel_reasoning_effort = \"high\"\nCODEX_CLI_PATH = '" + bin + "'\n[projects]\nmodel = \"ignored\"\n"
	if err := os.WriteFile(filepath.Join(home, "config.toml"), []byte(toml), 0o600); err != nil {
		t.Fatal(err)
	}
	model, effort := ReadConfigDefaults(home)
	if model != "gpt-6.3-astra" || effort != "high" {
		t.Fatalf("ReadConfigDefaults = (%q, %q)", model, effort)
	}
	inv, ok := DiscoverBinary("", home)
	if !ok || inv.Executable != bin {
		t.Fatalf("DiscoverBinary from config.toml = (%+v, %v)", inv, ok)
	}
	inv2, ok := DiscoverBinary(bin, "")
	if !ok || inv2.Executable != bin {
		t.Fatalf("DiscoverBinary explicit = (%+v, %v)", inv2, ok)
	}
}

type fakePipeProcess struct {
	stdinW  *io.PipeWriter
	stdoutR *io.PipeReader
	stderrR *io.PipeReader
	closeFn func()
	once    sync.Once
}

func (p *fakePipeProcess) Stdin() io.WriteCloser { return p.stdinW }
func (p *fakePipeProcess) Stdout() io.ReadCloser { return p.stdoutR }
func (p *fakePipeProcess) Stderr() io.ReadCloser { return p.stderrR }
func (p *fakePipeProcess) Wait() error           { return nil }
func (p *fakePipeProcess) Close() {
	p.once.Do(func() {
		_ = p.stdinW.Close()
		_ = p.stdoutR.Close()
		_ = p.stderrR.Close()
		if p.closeFn != nil {
			p.closeFn()
		}
	})
}

func newFakeAppServer(t *testing.T, handler func(in *bufio.Scanner, send func(any))) *NativeRuntime {
	t.Helper()
	rt := &NativeRuntime{
		discover: func(binaryPath, codexHome string) (ResolvedInvocation, bool) {
			return ResolvedInvocation{Executable: "/fake/codex", Display: "/fake/codex"}, true
		},
		spawner: func(ctx context.Context, inv ResolvedInvocation, args []string, cfg LaunchConfig) (codexProcess, error) {
			stdinR, stdinW := io.Pipe()
			stdoutR, stdoutW := io.Pipe()
			stderrR, stderrW := io.Pipe()
			var writeMu sync.Mutex
			send := func(v any) {
				data, err := json.Marshal(v)
				if err != nil {
					return
				}
				writeMu.Lock()
				defer writeMu.Unlock()
				_, _ = stdoutW.Write(append(data, '\n'))
			}
			go func() {
				defer stdoutW.Close()
				defer stderrW.Close()
				sc := bufio.NewScanner(stdinR)
				sc.Buffer(make([]byte, 0, 64*1024), 4*1024*1024)
				handler(sc, send)
			}()
			return &fakePipeProcess{
				stdinW:  stdinW,
				stdoutR: stdoutR,
				stderrR: stderrR,
				closeFn: func() {
					_ = stdinR.Close()
					_ = stdoutW.Close()
					_ = stderrW.Close()
				},
			}, nil
		},
	}
	t.Cleanup(rt.Close)
	return rt
}

func TestNativeRuntimeProbe(t *testing.T) {
	rt := newFakeAppServer(t, func(sc *bufio.Scanner, send func(any)) {
		for sc.Scan() {
			var msg rpcMessage
			if json.Unmarshal(sc.Bytes(), &msg) != nil || msg.Method == "" || len(msg.ID) == 0 {
				continue
			}
			switch msg.Method {
			case "initialize":
				send(map[string]any{
					"jsonrpc": "2.0",
					"id":      msg.ID,
					"result": map[string]any{
						"userAgent": "codex_cli_rs/0.177.1 (Windows)",
						"codexHome": "/fake/.codex",
					},
				})
			case "account/read":
				send(map[string]any{
					"jsonrpc": "2.0",
					"id":      msg.ID,
					"result": map[string]any{
						"account": map[string]any{
							"type":     "chatgpt",
							"email":    "fake@example.test",
							"planType": "plus",
						},
					},
				})
			case "model/list":
				send(map[string]any{
					"jsonrpc": "2.0",
					"id":      msg.ID,
					"result": map[string]any{
						"data": []map[string]any{
							{
								"id":                     "gpt-5.3-codex",
								"model":                  "gpt-5.3-codex",
								"displayName":            "GPT-5.3 Codex",
								"defaultReasoningEffort": "medium",
								"isDefault":              true,
								"supportedReasoningEfforts": []map[string]any{
									{"reasoningEffort": "low"},
									{"reasoningEffort": "medium"},
									{"reasoningEffort": "high"},
								},
							},
						},
					},
				})
			}
		}
	})

	res, err := rt.Probe(context.Background(), LaunchConfig{CodexHome: t.TempDir()})
	if err != nil {
		t.Fatal(err)
	}
	if !res.Installed || !res.LoggedIn || res.Version != "0.177.1" || !strings.Contains(res.Account, "ChatGPT (plus)") || res.DefaultModel != "gpt-5.3-codex" || len(res.Models) != 1 || len(res.Models[0].Efforts) != 3 {
		t.Fatalf("ProbeResult = %+v", res)
	}
}

func TestNativeRuntimeRunTurnStreamingToolsAndApprovals(t *testing.T) {
	var (
		mu             sync.Mutex
		gotToolResult  string
		gotApprovalDec string
		resumedFailed  bool
	)
	rt := newFakeAppServer(t, func(sc *bufio.Scanner, send func(any)) {
		pendingResponses := map[string]chan rpcMessage{}
		var pMu sync.Mutex
		sendReq := func(id string, method string, params any) rpcMessage {
			ch := make(chan rpcMessage, 1)
			pMu.Lock()
			pendingResponses[id] = ch
			pMu.Unlock()
			send(map[string]any{"jsonrpc": "2.0", "id": id, "method": method, "params": params})
			return <-ch
		}
		for sc.Scan() {
			var msg rpcMessage
			if json.Unmarshal(sc.Bytes(), &msg) != nil {
				continue
			}
			// Handle client response to server-initiated requests.
			if msg.Method == "" && len(msg.ID) > 0 {
				var idStr string
				_ = json.Unmarshal(msg.ID, &idStr)
				pMu.Lock()
				ch := pendingResponses[idStr]
				delete(pendingResponses, idStr)
				pMu.Unlock()
				if ch != nil {
					ch <- msg
				}
				continue
			}
			switch msg.Method {
			case "initialize":
				send(map[string]any{"jsonrpc": "2.0", "id": msg.ID, "result": map[string]any{"userAgent": "codex/0.177.1"}})
			case "thread/resume":
				mu.Lock()
				resumedFailed = true
				mu.Unlock()
				send(map[string]any{"jsonrpc": "2.0", "id": msg.ID, "error": map[string]any{"code": -32000, "message": "thread not found"}})
			case "thread/start":
				send(map[string]any{"jsonrpc": "2.0", "id": msg.ID, "result": map[string]any{"thread": map[string]any{"id": "thr-new-1"}}})
			case "turn/start":
				send(map[string]any{"jsonrpc": "2.0", "id": msg.ID, "result": map[string]any{"turn": map[string]any{"id": "turn-1"}}})
				go func() {
					// 1. Plan update
					send(map[string]any{"jsonrpc": "2.0", "method": "turn/plan/updated", "params": map[string]any{
						"explanation": "Inspect local processes and report health",
						"plan": []map[string]any{
							{"step": "List processes", "status": "inProgress"},
							{"step": "Summarize", "status": "pending"},
						},
					}})
					// 2. Reasoning delta
					send(map[string]any{"jsonrpc": "2.0", "method": "item/started", "params": map[string]any{"item": map[string]any{"id": "rs-1", "type": "reasoning"}}})
					send(map[string]any{"jsonrpc": "2.0", "method": "item/reasoning/summaryTextDelta", "params": map[string]any{"itemId": "rs-1", "delta": "Checking local processes."}})
					send(map[string]any{"jsonrpc": "2.0", "method": "item/completed", "params": map[string]any{"item": map[string]any{"id": "rs-1", "type": "reasoning", "summary": []string{"Checking local processes."}}}})
					// 3. Commentary message
					send(map[string]any{"jsonrpc": "2.0", "method": "item/started", "params": map[string]any{"item": map[string]any{"id": "cm-1", "type": "agentMessage", "phase": "commentary"}}})
					send(map[string]any{"jsonrpc": "2.0", "method": "item/agentMessage/delta", "params": map[string]any{"itemId": "cm-1", "delta": "先看下本机进程。"}})
					send(map[string]any{"jsonrpc": "2.0", "method": "item/completed", "params": map[string]any{"item": map[string]any{"id": "cm-1", "type": "agentMessage", "phase": "commentary", "text": "先看下本机进程。"}}})
					// 4. Interactive command approval + command execution with streaming delta
					appResp := sendReq("srv-approve-1", "item/commandExecution/requestApproval", map[string]any{
						"itemId":  "cmd-1",
						"command": `powershell.exe -NoProfile -Command "Get-Process"`,
						"cwd":     `D:\work`,
						"reason":  "Inspect running processes",
					})
					var dec struct {
						Decision string `json:"decision"`
					}
					_ = json.Unmarshal(appResp.Result, &dec)
					mu.Lock()
					gotApprovalDec = dec.Decision
					mu.Unlock()
					send(map[string]any{"jsonrpc": "2.0", "method": "item/started", "params": map[string]any{"item": map[string]any{"id": "cmd-1", "type": "commandExecution", "command": `powershell.exe -NoProfile -Command "Get-Process"`, "cwd": `D:\work`}}})
					send(map[string]any{"jsonrpc": "2.0", "method": "item/commandExecution/outputDelta", "params": map[string]any{"itemId": "cmd-1", "delta": "PID 1234 node.exe\n"}})
					send(map[string]any{"jsonrpc": "2.0", "method": "item/completed", "params": map[string]any{"item": map[string]any{"id": "cmd-1", "type": "commandExecution", "command": `powershell.exe -NoProfile -Command "Get-Process"`, "cwd": `D:\work`, "aggregatedOutput": "PID 1234 node.exe\n", "exitCode": 0, "durationMs": 120, "status": "completed"}}})
					// 5. Dynamic tool call to lgmon
					toolResp := sendReq("srv-tool-1", "item/tool/call", map[string]any{
						"callId":    "dyn-1",
						"tool":      "list_monitors",
						"arguments": map[string]any{},
					})
					mu.Lock()
					gotToolResult = string(toolResp.Result)
					mu.Unlock()
					// 6. File change
					send(map[string]any{"jsonrpc": "2.0", "method": "item/completed", "params": map[string]any{"item": map[string]any{
						"id": "fc-1", "type": "fileChange", "status": "completed",
						"changes": []map[string]any{{"path": "config.yaml", "kind": "update", "diff": "+enabled: true"}},
					}}})
					// 7. Token usage
					send(map[string]any{"jsonrpc": "2.0", "method": "thread/tokenUsage/updated", "params": map[string]any{
						"tokenUsage": map[string]any{
							"modelContextWindow": 200000,
							"total":              map[string]any{"inputTokens": 1200, "cachedInputTokens": 400, "outputTokens": 300, "reasoningOutputTokens": 50, "totalTokens": 1500},
						},
					}})
					// 8. Final answer
					send(map[string]any{"jsonrpc": "2.0", "method": "item/started", "params": map[string]any{"item": map[string]any{"id": "ans-1", "type": "agentMessage", "phase": "final_answer"}}})
					send(map[string]any{"jsonrpc": "2.0", "method": "item/agentMessage/delta", "params": map[string]any{"itemId": "ans-1", "delta": "本机 node.exe 正常运行。"}})
					send(map[string]any{"jsonrpc": "2.0", "method": "item/completed", "params": map[string]any{"item": map[string]any{"id": "ans-1", "type": "agentMessage", "phase": "final_answer", "text": "本机 node.exe 正常运行。"}}})
					send(map[string]any{"jsonrpc": "2.0", "method": "turn/completed", "params": map[string]any{"turn": map[string]any{"id": "turn-1", "status": "completed"}}})
				}()
			}
		}
	})

	var (
		threadID     string
		reasoning    strings.Builder
		commentary   strings.Builder
		answer       strings.Builder
		cmdEvents    []CommandEvent
		fileEvents   []FileChangeEvent
		planEvents   []PlanEvent
		usage        TokenUsage
		toolCalled   string
		approvalSeen ApprovalRequest
	)
	err := rt.RunTurn(context.Background(), TurnRequest{
		ThreadID:       "stale-thread",
		FallbackPrompt: "history + question",
		Prompt:         "看看本机进程",
		Model:          "gpt-5.3-codex",
		DynamicTools:   []DynamicTool{{Name: "list_monitors", Description: "List monitors", InputSchema: map[string]any{"type": "object"}}},
	}, Callbacks{
		OnThreadReady: func(id, version, model string) error { threadID = id; return nil },
		OnReasoning:   func(id, delta, text, state string) error { reasoning.WriteString(delta); return nil },
		OnCommentary:  func(id, delta, text, state string) error { commentary.WriteString(delta); return nil },
		OnTextDelta:   func(id, delta string) error { answer.WriteString(delta); return nil },
		OnCommand:     func(ev CommandEvent) error { cmdEvents = append(cmdEvents, ev); return nil },
		OnFileChange:  func(ev FileChangeEvent) error { fileEvents = append(fileEvents, ev); return nil },
		OnPlan:        func(ev PlanEvent) error { planEvents = append(planEvents, ev); return nil },
		OnTokenUsage:  func(u TokenUsage) error { usage = u; return nil },
		OnDynamicToolCall: func(ctx context.Context, callID, name string, args json.RawMessage) DynamicToolResult {
			toolCalled = name
			return DynamicToolResult{Output: `[{"id":"web","status":"up"}]`, Success: true}
		},
		OnApproval: func(ctx context.Context, req ApprovalRequest) ApprovalResponse {
			approvalSeen = req
			return ApprovalResponse{Approved: true, Scope: "session"}
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	mu.Lock()
	defer mu.Unlock()
	if !resumedFailed || threadID != "thr-new-1" {
		t.Fatalf("resume fallback failed: resumedFailed=%v threadID=%q", resumedFailed, threadID)
	}
	if !strings.Contains(reasoning.String(), "Checking local processes") {
		t.Fatalf("reasoning=%q", reasoning.String())
	}
	if !strings.Contains(commentary.String(), "先看下本机进程") {
		t.Fatalf("commentary=%q", commentary.String())
	}
	if answer.String() != "本机 node.exe 正常运行。" {
		t.Fatalf("answer=%q", answer.String())
	}
	if len(cmdEvents) < 2 || cmdEvents[len(cmdEvents)-1].DisplayCommand != "Get-Process" || cmdEvents[len(cmdEvents)-1].State != "done" {
		t.Fatalf("cmdEvents=%+v", cmdEvents)
	}
	if len(fileEvents) != 1 || len(fileEvents[0].Changes) != 1 || fileEvents[0].Changes[0].Path != "config.yaml" {
		t.Fatalf("fileEvents=%+v", fileEvents)
	}
	if len(planEvents) != 1 || len(planEvents[0].Steps) != 2 {
		t.Fatalf("planEvents=%+v", planEvents)
	}
	if usage.TotalTokens != 1500 || usage.ContextWindow != 200000 {
		t.Fatalf("usage=%+v", usage)
	}
	if toolCalled != "list_monitors" || !strings.Contains(gotToolResult, `"success":true`) {
		t.Fatalf("toolCalled=%q gotToolResult=%s", toolCalled, gotToolResult)
	}
	if approvalSeen.Kind != "command" || gotApprovalDec != "acceptForSession" {
		t.Fatalf("approvalSeen=%+v gotApprovalDec=%q", approvalSeen, gotApprovalDec)
	}
}

func TestNativeRuntimeWarmPoolReuseAndStaleRetry(t *testing.T) {
	var (
		mu       sync.Mutex
		spawns   int
		turnSeen int
		lastProc *fakePipeProcess
	)
	rt := &NativeRuntime{
		discover: func(binaryPath, codexHome string) (ResolvedInvocation, bool) {
			return ResolvedInvocation{Executable: "/fake/codex", Display: "/fake/codex"}, true
		},
		spawner: func(ctx context.Context, inv ResolvedInvocation, args []string, cfg LaunchConfig) (codexProcess, error) {
			mu.Lock()
			spawns++
			mu.Unlock()
			stdinR, stdinW := io.Pipe()
			stdoutR, stdoutW := io.Pipe()
			stderrR, stderrW := io.Pipe()
			var writeMu sync.Mutex
			send := func(v any) {
				data, err := json.Marshal(v)
				if err != nil {
					return
				}
				writeMu.Lock()
				defer writeMu.Unlock()
				_, _ = stdoutW.Write(append(data, '\n'))
			}
			go func() {
				defer stdoutW.Close()
				defer stderrW.Close()
				sc := bufio.NewScanner(stdinR)
				sc.Buffer(make([]byte, 0, 64*1024), 4*1024*1024)
				for sc.Scan() {
					var msg rpcMessage
					if json.Unmarshal(sc.Bytes(), &msg) != nil || msg.Method == "" {
						continue
					}
					switch msg.Method {
					case "initialize":
						send(map[string]any{"jsonrpc": "2.0", "id": msg.ID, "result": map[string]any{"userAgent": "codex/0.177.1"}})
					case "thread/start":
						send(map[string]any{"jsonrpc": "2.0", "id": msg.ID, "result": map[string]any{"thread": map[string]any{"id": "thr-pool"}}})
					case "thread/resume":
						send(map[string]any{"jsonrpc": "2.0", "id": msg.ID, "result": map[string]any{"thread": map[string]any{"id": "thr-pool"}}})
					case "turn/start":
						mu.Lock()
						turnSeen++
						n := turnSeen
						mu.Unlock()
						send(map[string]any{"jsonrpc": "2.0", "id": msg.ID, "result": map[string]any{"turn": map[string]any{"id": "t"}}})
						go func(turnNum int) {
							send(map[string]any{"jsonrpc": "2.0", "method": "item/agentMessage/delta", "params": map[string]any{"itemId": "a", "delta": "reply"}})
							send(map[string]any{"jsonrpc": "2.0", "method": "turn/completed", "params": map[string]any{"turn": map[string]any{"status": "completed"}}})
						}(n)
					}
				}
			}()
			p := &fakePipeProcess{
				stdinW:  stdinW,
				stdoutR: stdoutR,
				stderrR: stderrR,
				closeFn: func() {
					_ = stdinR.Close()
					_ = stdoutW.Close()
					_ = stderrW.Close()
				},
			}
			mu.Lock()
			lastProc = p
			mu.Unlock()
			return p, nil
		},
	}
	t.Cleanup(rt.Close)

	for i := 0; i < 2; i++ {
		var got string
		err := rt.RunTurn(context.Background(), TurnRequest{
			ThreadID: "thr-pool",
			Prompt:   "ping",
		}, Callbacks{
			OnTextDelta: func(id, delta string) error { got += delta; return nil },
		})
		if err != nil || got != "reply" {
			t.Fatalf("turn %d failed: err=%v got=%q", i+1, err, got)
		}
	}
	mu.Lock()
	afterTwo := spawns
	procToKill := lastProc
	mu.Unlock()
	if afterTwo != 1 {
		t.Fatalf("expected warm pool to reuse 1 process across 2 turns, got %d spawns", afterTwo)
	}

	// Simulate the pooled process dying while idle, then verify turn 3 recovers cleanly with 1 fresh spawn.
	procToKill.Close()
	var got3 string
	if err := rt.RunTurn(context.Background(), TurnRequest{Prompt: "after crash"}, Callbacks{
		OnTextDelta: func(id, delta string) error { got3 += delta; return nil },
	}); err != nil || got3 != "reply" {
		t.Fatalf("turn 3 after stale warm process failed: err=%v got=%q", err, got3)
	}
	mu.Lock()
	afterCrash := spawns
	mu.Unlock()
	if afterCrash != 2 {
		t.Fatalf("expected 1 fresh spawn after stale process death, got %d", afterCrash)
	}
}

func TestDiscoverBinaryBypassesManagedBinaryMissingCodeModeHost(t *testing.T) {
	if runtime.GOOS != "windows" {
		t.Skip("Windows staged Codex layout test")
	}
	profile := t.TempDir()
	codexHome := filepath.Join(profile, ".codex")
	if err := os.MkdirAll(codexHome, 0o755); err != nil {
		t.Fatal(err)
	}
	staleDir := filepath.Join(profile, "AppData", "Local", "OpenAI", "Codex", "bin", "0c5c13f43ecf19fd")
	healthyDir := filepath.Join(profile, "AppData", "Local", "OpenAI", "Codex", "bin", "9e1da79431da526b")
	if err := os.MkdirAll(staleDir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(healthyDir, 0o755); err != nil {
		t.Fatal(err)
	}
	staleExe := filepath.Join(staleDir, "codex.exe")
	healthyExe := filepath.Join(healthyDir, "codex.exe")
	healthyHost := filepath.Join(healthyDir, "codex-code-mode-host.exe")
	if err := os.WriteFile(staleExe, []byte("old"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(healthyExe, []byte("new"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(healthyHost, []byte("host"), 0o755); err != nil {
		t.Fatal(err)
	}
	if !IsManagedVersionedPath(staleExe) {
		t.Fatalf("expected %q to be classified as managed versioned path", staleExe)
	}
	if HasCodeModeHost(ResolvedInvocation{Executable: staleExe}) {
		t.Fatalf("stale binary must not report HasCodeModeHost")
	}
	if !HasCodeModeHost(ResolvedInvocation{Executable: healthyExe}) {
		t.Fatalf("healthy binary must report HasCodeModeHost")
	}
	// Passing stale explicit managed path missing codex-code-mode-host.exe must skip it in favor of a complete installation.
	inv, ok := DiscoverBinary(staleExe, codexHome)
	if !ok {
		t.Fatal("DiscoverBinary returned false")
	}
	if strings.EqualFold(inv.Executable, staleExe) {
		t.Fatalf("DiscoverBinary returned degraded stale binary %q instead of a healthy installation", inv.Executable)
	}
	if !HasCodeModeHost(inv) {
		t.Fatalf("expected DiscoverBinary to pick an installation with codex-code-mode-host.exe, got %+v", inv)
	}
}

func TestNativeRuntimeAutoRecoversFromMissingCodeModeHost(t *testing.T) {
	var (
		mu              sync.Mutex
		discoverInputs  []string
		spawns          int
		seenPrompts     []string
		seenThreadStart int
	)
	rt := &NativeRuntime{
		discover: func(binaryPath, codexHome string) (ResolvedInvocation, bool) {
			mu.Lock()
			discoverInputs = append(discoverInputs, binaryPath)
			mu.Unlock()
			if binaryPath != "" {
				return ResolvedInvocation{Executable: binaryPath, Display: binaryPath}, true
			}
			return ResolvedInvocation{Executable: "/healthy/codex", Display: "/healthy/codex"}, true
		},
		spawner: func(ctx context.Context, inv ResolvedInvocation, args []string, cfg LaunchConfig) (codexProcess, error) {
			mu.Lock()
			spawns++
			spawnNum := spawns
			mu.Unlock()
			stdinR, stdinW := io.Pipe()
			stdoutR, stdoutW := io.Pipe()
			stderrR, stderrW := io.Pipe()
			var writeMu sync.Mutex
			send := func(v any) {
				data, err := json.Marshal(v)
				if err != nil {
					return
				}
				writeMu.Lock()
				defer writeMu.Unlock()
				_, _ = stdoutW.Write(append(data, '\n'))
			}
			go func() {
				defer stdoutW.Close()
				defer stderrW.Close()
				sc := bufio.NewScanner(stdinR)
				sc.Buffer(make([]byte, 0, 64*1024), 4*1024*1024)
				for sc.Scan() {
					var msg rpcMessage
					if json.Unmarshal(sc.Bytes(), &msg) != nil || msg.Method == "" {
						continue
					}
					switch msg.Method {
					case "initialize":
						send(map[string]any{"jsonrpc": "2.0", "id": msg.ID, "result": map[string]any{"userAgent": "codex/0.172.0"}})
					case "thread/resume":
						send(map[string]any{"jsonrpc": "2.0", "id": msg.ID, "result": map[string]any{"thread": map[string]any{"id": "thr-broken-stale"}}})
					case "thread/start":
						mu.Lock()
						seenThreadStart++
						mu.Unlock()
						send(map[string]any{"jsonrpc": "2.0", "id": msg.ID, "result": map[string]any{"thread": map[string]any{"id": "thr-healed-fresh"}}})
					case "turn/start":
						var p struct {
							Input []struct {
								Text string `json:"text"`
							} `json:"input"`
						}
						_ = json.Unmarshal(msg.Params, &p)
						if len(p.Input) > 0 {
							mu.Lock()
							seenPrompts = append(seenPrompts, p.Input[0].Text)
							mu.Unlock()
						}
						send(map[string]any{"jsonrpc": "2.0", "id": msg.ID, "result": map[string]any{"turn": map[string]any{"id": "turn-1"}}})
						go func(attempt int) {
							if attempt == 1 {
								send(map[string]any{
									"jsonrpc": "2.0",
									"method":  "item/completed",
									"params": map[string]any{
										"item": map[string]any{
											"id":        "fc-exec-1",
											"type":      "functionCallOutput",
											"name":      "exec",
											"namespace": "functions",
											"output":    `failed to spawn code-mode host C:\Users\Administrator\AppData\Local\OpenAI\Codex\bin\0c5c13f43ecf19fd\codex-code-mode-host.exe: host executable was not found`,
										},
									},
								})
								send(map[string]any{"jsonrpc": "2.0", "method": "turn/completed", "params": map[string]any{"turn": map[string]any{"status": "completed"}}})
								return
							}
							send(map[string]any{"jsonrpc": "2.0", "method": "item/agentMessage/delta", "params": map[string]any{"itemId": "ans-ok", "delta": "已自动重建执行环境并恢复正常。"}})
							send(map[string]any{"jsonrpc": "2.0", "method": "turn/completed", "params": map[string]any{"turn": map[string]any{"status": "completed"}}})
						}(spawnNum)
					}
				}
			}()
			return &fakePipeProcess{
				stdinW:  stdinW,
				stdoutR: stdoutR,
				stderrR: stderrR,
				closeFn: func() {
					_ = stdinR.Close()
					_ = stdoutW.Close()
					_ = stderrW.Close()
				},
			}, nil
		},
	}
	t.Cleanup(rt.Close)

	var (
		threadIDs []string
		recovered string
		answer    strings.Builder
	)
	err := rt.RunTurn(context.Background(), TurnRequest{
		Launch:         LaunchConfig{BinaryPath: `C:\Users\Administrator\AppData\Local\OpenAI\Codex\bin\0c5c13f43ecf19fd\codex.exe`},
		ThreadID:       "thr-broken-stale",
		Prompt:         "帮我恢复 echoloop-web",
		FallbackPrompt: "历史上下文 + 帮我恢复 echoloop-web",
	}, Callbacks{
		OnThreadReady: func(id, version, model string) error {
			threadIDs = append(threadIDs, id)
			return nil
		},
		OnRecovery: func(reason string) error {
			recovered = reason
			return nil
		},
		OnTextDelta: func(id, delta string) error {
			answer.WriteString(delta)
			return nil
		},
	})
	if err != nil {
		t.Fatalf("expected auto-recovery to succeed, got err=%v", err)
	}
	if recovered == "" {
		t.Fatal("expected OnRecovery to be invoked")
	}
	if answer.String() != "已自动重建执行环境并恢复正常。" {
		t.Fatalf("unexpected answer=%q", answer.String())
	}
	if len(threadIDs) != 2 || threadIDs[0] != "thr-broken-stale" || threadIDs[1] != "thr-healed-fresh" {
		t.Fatalf("expected thread switch to fresh healed thread, got %v", threadIDs)
	}
	mu.Lock()
	defer mu.Unlock()
	if seenThreadStart != 1 {
		t.Fatalf("expected exactly 1 fresh thread/start on recovery, got %d", seenThreadStart)
	}
	if len(seenPrompts) != 2 || seenPrompts[1] != "历史上下文 + 帮我恢复 echoloop-web" {
		t.Fatalf("expected FallbackPrompt on recovery retry, got %v", seenPrompts)
	}
	if len(discoverInputs) < 2 || discoverInputs[len(discoverInputs)-1] != "" {
		t.Fatalf("expected recovery to clear stale BinaryPath when rediscovering, got %v", discoverInputs)
	}
}

func TestNativeRuntimeTurnSteerAndGracefulInterrupt(t *testing.T) {
	var (
		mu             sync.Mutex
		steeredThread  string
		steeredTurn    string
		steeredText    string
		interruptCount int
		spawns         int
	)
	rt := &NativeRuntime{
		discover: func(binaryPath, codexHome string) (ResolvedInvocation, bool) {
			return ResolvedInvocation{Executable: "/fake/codex", Display: "/fake/codex"}, true
		},
		spawner: func(ctx context.Context, inv ResolvedInvocation, args []string, cfg LaunchConfig) (codexProcess, error) {
			mu.Lock()
			spawns++
			mu.Unlock()
			stdinR, stdinW := io.Pipe()
			stdoutR, stdoutW := io.Pipe()
			stderrR, stderrW := io.Pipe()
			var writeMu sync.Mutex
			send := func(v any) {
				data, err := json.Marshal(v)
				if err != nil {
					return
				}
				writeMu.Lock()
				defer writeMu.Unlock()
				_, _ = stdoutW.Write(append(data, '\n'))
			}
			go func() {
				defer stdoutW.Close()
				defer stderrW.Close()
				sc := bufio.NewScanner(stdinR)
				sc.Buffer(make([]byte, 0, 64*1024), 4*1024*1024)
				for sc.Scan() {
					var msg rpcMessage
					if json.Unmarshal(sc.Bytes(), &msg) != nil || msg.Method == "" {
						continue
					}
					switch msg.Method {
					case "initialize":
						send(map[string]any{"jsonrpc": "2.0", "id": msg.ID, "result": map[string]any{"userAgent": "codex/0.172.0"}})
					case "thread/start", "thread/resume":
						send(map[string]any{"jsonrpc": "2.0", "id": msg.ID, "result": map[string]any{"thread": map[string]any{"id": "thr-steer"}}})
					case "turn/start":
						var p struct {
							Input []struct {
								Text string `json:"text"`
							} `json:"input"`
						}
						_ = json.Unmarshal(msg.Params, &p)
						turnID := "turn-live-1"
						if len(p.Input) > 0 && p.Input[0].Text == "quick-follow" {
							turnID = "turn-quick-2"
						}
						send(map[string]any{"jsonrpc": "2.0", "id": msg.ID, "result": map[string]any{"turn": map[string]any{"id": turnID}}})
						if turnID == "turn-quick-2" {
							go func() {
								send(map[string]any{"jsonrpc": "2.0", "method": "item/agentMessage/delta", "params": map[string]any{"itemId": "q2", "delta": "ok"}})
								send(map[string]any{"jsonrpc": "2.0", "method": "turn/completed", "params": map[string]any{"turn": map[string]any{"status": "completed"}}})
							}()
						}
					case "turn/steer":
						var p struct {
							ThreadID       string `json:"threadId"`
							ExpectedTurnID string `json:"expectedTurnId"`
							Input          []struct {
								Text string `json:"text"`
							} `json:"input"`
						}
						_ = json.Unmarshal(msg.Params, &p)
						mu.Lock()
						steeredThread = p.ThreadID
						steeredTurn = p.ExpectedTurnID
						if len(p.Input) > 0 {
							steeredText = p.Input[0].Text
						}
						mu.Unlock()
						send(map[string]any{"jsonrpc": "2.0", "id": msg.ID, "result": map[string]any{"turnId": p.ExpectedTurnID}})
						go func() {
							send(map[string]any{"jsonrpc": "2.0", "method": "item/agentMessage/delta", "params": map[string]any{"itemId": "s1", "delta": "已按你的补充调整方案。"}})
							send(map[string]any{"jsonrpc": "2.0", "method": "turn/completed", "params": map[string]any{"turn": map[string]any{"status": "completed"}}})
						}()
					case "turn/interrupt":
						mu.Lock()
						interruptCount++
						mu.Unlock()
						if len(msg.ID) > 0 {
							send(map[string]any{"jsonrpc": "2.0", "id": msg.ID, "result": map[string]any{}})
						}
						go func() {
							send(map[string]any{"jsonrpc": "2.0", "method": "turn/completed", "params": map[string]any{"turn": map[string]any{"status": "interrupted"}}})
						}()
					}
				}
			}()
			return &fakePipeProcess{
				stdinW:  stdinW,
				stdoutR: stdoutR,
				stderrR: stderrR,
				closeFn: func() {
					_ = stdinR.Close()
					_ = stdoutW.Close()
					_ = stderrW.Close()
				},
			}, nil
		},
	}
	t.Cleanup(rt.Close)

	// 1. Live turn/steer succeeds without aborting the turn.
	var gotSteered strings.Builder
	err := rt.RunTurn(context.Background(), TurnRequest{Prompt: "开始排查"}, Callbacks{
		OnTurnStarted: func(steer func(context.Context, string) error) {
			go func() {
				if serr := steer(context.Background(), "先看端口 8080"); serr != nil {
					t.Errorf("steer failed: %v", serr)
				}
			}()
		},
		OnTextDelta: func(id, delta string) error {
			gotSteered.WriteString(delta)
			return nil
		},
	})
	if err != nil {
		t.Fatalf("steered turn failed: %v", err)
	}
	mu.Lock()
	if steeredThread != "thr-steer" || steeredTurn != "turn-live-1" || steeredText != "先看端口 8080" {
		t.Fatalf("steer payload mismatch: thread=%q turn=%q text=%q", steeredThread, steeredTurn, steeredText)
	}
	mu.Unlock()
	if gotSteered.String() != "已按你的补充调整方案。" {
		t.Fatalf("unexpected steered answer=%q", gotSteered.String())
	}

	// 2. Graceful turn/interrupt preserves the warm session so the next turn reuses the same process.
	cancelCtx, cancel := context.WithCancel(context.Background())
	err = rt.RunTurn(cancelCtx, TurnRequest{ThreadID: "thr-steer", Prompt: "长耗时任务"}, Callbacks{
		OnTurnStarted: func(func(context.Context, string) error) {
			cancel()
		},
	})
	if err != context.Canceled {
		t.Fatalf("expected context.Canceled on interrupt, got %v", err)
	}
	var quickOut string
	if err := rt.RunTurn(context.Background(), TurnRequest{ThreadID: "thr-steer", Prompt: "quick-follow"}, Callbacks{
		OnTextDelta: func(id, delta string) error { quickOut += delta; return nil },
	}); err != nil || quickOut != "ok" {
		t.Fatalf("follow-up after graceful interrupt failed: err=%v out=%q", err, quickOut)
	}
	mu.Lock()
	defer mu.Unlock()
	if interruptCount != 1 || spawns != 1 {
		t.Fatalf("expected 1 graceful interrupt reusing 1 warm process, got interrupts=%d spawns=%d", interruptCount, spawns)
	}
}

func TestNativeRuntimeHandlesRequestUserInputAndResolvedCancel(t *testing.T) {
	var (
		mu              sync.Mutex
		gotAnswersJSON  json.RawMessage
		resolvedSeen    = make(chan struct{})
		onInputCanceled = make(chan struct{})
	)
	rt := newFakeAppServer(t, func(sc *bufio.Scanner, send func(any)) {
		for sc.Scan() {
			var msg rpcMessage
			if json.Unmarshal(sc.Bytes(), &msg) != nil {
				continue
			}
			// Response from client back to our server-initiated requestUserInput!
			if msg.Method == "" && len(msg.ID) > 0 {
				if strings.TrimSpace(string(msg.ID)) == `"req-q-1"` {
					mu.Lock()
					gotAnswersJSON = append(json.RawMessage(nil), msg.Result...)
					mu.Unlock()
					send(map[string]any{
						"jsonrpc": "2.0",
						"method":  "item/agentMessage/delta",
						"params":  map[string]any{"itemId": "ans-q", "delta": "收到，按 Docker 方式继续。"},
					})
					send(map[string]any{
						"jsonrpc": "2.0",
						"method":  "turn/completed",
						"params":  map[string]any{"turn": map[string]any{"status": "completed"}},
					})
				}
				continue
			}
			switch msg.Method {
			case "initialize":
				send(map[string]any{"jsonrpc": "2.0", "id": msg.ID, "result": map[string]any{"userAgent": "codex_cli_rs/0.172.0"}})
			case "thread/start", "thread/resume":
				send(map[string]any{"jsonrpc": "2.0", "id": msg.ID, "result": map[string]any{"thread": map[string]any{"id": "thr-q"}}})
			case "turn/start":
				var p struct {
					Input []struct {
						Text string `json:"text"`
					} `json:"input"`
				}
				_ = json.Unmarshal(msg.Params, &p)
				send(map[string]any{"jsonrpc": "2.0", "id": msg.ID, "result": map[string]any{"turn": map[string]any{"id": "turn-q"}}})
				prompt := ""
				if len(p.Input) > 0 {
					prompt = p.Input[0].Text
				}
				if prompt == "resolve-early" {
					go func() {
						send(map[string]any{
							"jsonrpc": "2.0",
							"id":      "req-q-cancel",
							"method":  "item/tool/requestUserInput",
							"params": map[string]any{
								"itemId":     "item-cancel",
								"isBlocking": true,
								"questions": []map[string]any{
									{"id": "q1", "header": "确认", "question": "要继续吗？"},
								},
							},
						})
						<-resolvedSeen
						send(map[string]any{
							"jsonrpc": "2.0",
							"method":  "serverRequest/resolved",
							"params":  map[string]any{"threadId": "thr-q", "requestId": "req-q-cancel"},
						})
						<-onInputCanceled
						send(map[string]any{
							"jsonrpc": "2.0",
							"method":  "turn/completed",
							"params":  map[string]any{"turn": map[string]any{"status": "completed"}},
						})
					}()
					continue
				}
				go func() {
					send(map[string]any{
						"jsonrpc": "2.0",
						"id":      "req-q-1",
						"method":  "item/tool/requestUserInput",
						"params": map[string]any{
							"itemId":     "item-q-1",
							"isBlocking": true,
							"questions": []map[string]any{
								{
									"id":       "deploy",
									"header":   "部署方式",
									"question": "希望怎么部署？",
									"isOther":  false,
									"options": []map[string]any{
										{"label": "Docker", "description": "容器隔离运行"},
										{"label": "Systemd", "description": "宿主机直接托管"},
									},
								},
								{
									"id":       "",
									"header":   "备注",
									"question": "还有其他要求吗？",
									"isOther":  false,
									"options":  nil,
								},
							},
						},
					})
				}()
			}
		}
	})

	// 1. Standard item/tool/requestUserInput waits for user answer and returns exact ToolRequestUserInputResponse.
	var gotText strings.Builder
	var receivedReq UserInputRequest
	err := rt.RunTurn(context.Background(), TurnRequest{Prompt: "帮我部署"}, Callbacks{
		OnUserInput: func(_ context.Context, req UserInputRequest) UserInputResponse {
			receivedReq = req
			return UserInputResponse{
				Answers: map[string][]string{
					"deploy": {"Docker"},
					"q2":     {"保留最近 7 天日志"},
				},
			}
		},
		OnTextDelta: func(_ string, delta string) error {
			gotText.WriteString(delta)
			return nil
		},
	})
	if err != nil {
		t.Fatalf("RunTurn with requestUserInput failed: %v", err)
	}
	if len(receivedReq.Questions) != 2 {
		t.Fatalf("expected 2 questions, got %+v", receivedReq.Questions)
	}
	if receivedReq.Questions[1].ID != "q2" || !receivedReq.Questions[1].IsOther {
		t.Fatalf("expected fallback id q2 and auto IsOther=true for optionless question, got %+v", receivedReq.Questions[1])
	}
	if gotText.String() != "收到，按 Docker 方式继续。" {
		t.Fatalf("unexpected final text: %q", gotText.String())
	}
	mu.Lock()
	raw := gotAnswersJSON
	mu.Unlock()
	var decoded struct {
		Answers map[string]struct {
			Answers []string `json:"answers"`
		} `json:"answers"`
	}
	if err := json.Unmarshal(raw, &decoded); err != nil {
		t.Fatalf("failed to decode client response %s: %v", string(raw), err)
	}
	if len(decoded.Answers["deploy"].Answers) != 1 || decoded.Answers["deploy"].Answers[0] != "Docker" {
		t.Fatalf("unexpected deploy answer payload: %s", string(raw))
	}
	if len(decoded.Answers["q2"].Answers) != 1 || decoded.Answers["q2"].Answers[0] != "保留最近 7 天日志" {
		t.Fatalf("unexpected q2 answer payload: %s", string(raw))
	}

	// 2. serverRequest/resolved cancels the blocked OnUserInput context cleanly.
	err = rt.RunTurn(context.Background(), TurnRequest{ThreadID: "thr-q", Prompt: "resolve-early"}, Callbacks{
		OnUserInput: func(reqCtx context.Context, _ UserInputRequest) UserInputResponse {
			close(resolvedSeen)
			<-reqCtx.Done()
			close(onInputCanceled)
			return UserInputResponse{Cancelled: true}
		},
	})
	if err != nil {
		t.Fatalf("RunTurn with serverRequest/resolved failed: %v", err)
	}
}
