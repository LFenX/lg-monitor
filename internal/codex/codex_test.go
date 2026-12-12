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
