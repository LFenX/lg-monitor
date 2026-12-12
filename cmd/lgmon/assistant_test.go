// Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor

package main

import (
	"bytes"
	"context"
	"encoding/json"
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/LFenX/lg-monitor/internal/codex"
	"github.com/LFenX/lg-monitor/internal/config"
	"github.com/LFenX/lg-monitor/internal/secrets"
)

type fakeCLICodexRuntime struct {
	probe codex.ProbeResult
}

func (f fakeCLICodexRuntime) Probe(context.Context, codex.LaunchConfig) (codex.ProbeResult, error) {
	return f.probe, nil
}
func (f fakeCLICodexRuntime) RunTurn(context.Context, codex.TurnRequest, codex.Callbacks) error {
	return nil
}

func runAssistantCLI(t *testing.T, store *memorySecrets, home, input string, args ...string) (string, error) {
	t.Helper()
	rt := fakeCLICodexRuntime{probe: codex.ProbeResult{
		Installed:    true,
		LoggedIn:     true,
		Account:      "ChatGPT (prolite)",
		Version:      "0.177.1",
		BinaryPath:   "/fake/codex",
		CodexHome:    "/fake/.codex",
		DefaultModel: "gpt-5.3-codex",
		Models:       []codex.ModelInfo{{ID: "gpt-5.3-codex"}},
	}}
	command := newAssistantCommandWithRuntime(func(string, *slog.Logger) (secrets.Store, error) { return store, nil }, rt)
	command.PersistentFlags().String("home", home, "test home")
	var output bytes.Buffer
	command.SetOut(&output)
	command.SetErr(&output)
	command.SetIn(strings.NewReader(input))
	command.SetArgs(args)
	err := command.Execute()
	return output.String(), err
}

func TestAssistantConnectStatusAndSetOptionalDashScope(t *testing.T) {
	const dashscope = "FAKE-dashscope-key-for-cli-test"
	home := t.TempDir()
	path := filepath.Join(home, "config", "settings.yaml")
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		t.Fatal(err)
	}
	// Legacy DeepSeek / vendor fields parse safely and are dropped when saving.
	if err := os.WriteFile(path, []byte("# keep me\npublicBaseUrl: http://127.0.0.1:7444\nassistant:\n  provider: deepseek\n  model: deepseek-chat\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	store := &memorySecrets{values: map[string][]byte{}}

	// Connect with --skip-probe binds local Codex CLI settings cleanly.
	out, err := runAssistantCLI(t, store, home, "", "connect", "--skip-probe", "--codex-path", "/fake/codex", "--codex-home", "/fake/.codex", "--model", "gpt-5.3-codex", "--effort", "high", "--sandbox", "workspace-write", "--approval", "on-request", "--json")
	if err != nil {
		t.Fatalf("assistant connect = %q, %v", out, err)
	}
	var connected struct {
		OK              bool   `json:"ok"`
		Connected       bool   `json:"connected"`
		CodexPath       string `json:"codexPath"`
		CodexHome       string `json:"codexHome"`
		Model           string `json:"model"`
		ReasoningEffort string `json:"reasoningEffort"`
		Sandbox         string `json:"sandbox"`
		ApprovalPolicy  string `json:"approvalPolicy"`
	}
	if err := json.Unmarshal([]byte(out), &connected); err != nil || !connected.OK || !connected.Connected || connected.CodexPath != "/fake/codex" || connected.Model != "gpt-5.3-codex" || connected.ReasoningEffort != "high" {
		t.Fatalf("connect result = %+v, %v (%s)", connected, err, out)
	}

	// Status reports current local Codex binding and optional Bailian key state.
	statusOut, err := runAssistantCLI(t, store, home, "", "status", "--json")
	if err != nil || !strings.Contains(statusOut, `"connected":true`) || !strings.Contains(statusOut, `"configured":true`) || !strings.Contains(statusOut, `"dashscopeKey":false`) {
		t.Fatalf("assistant status = %q, %v", statusOut, err)
	}

	// Optional Bailian key can be saved via `assistant set --key dashscope`.
	setOut, err := runAssistantCLI(t, store, home, dashscope+"\r\n", "set", "--region", "singapore", "--key", "dashscope", "--json")
	if err != nil || strings.Contains(setOut, dashscope) {
		t.Fatalf("assistant set = %q, %v", setOut, err)
	}
	var setRes struct {
		OK             bool   `json:"ok"`
		Region         string `json:"region"`
		EmbeddingModel string `json:"embeddingModel"`
		DashScopeKey   bool   `json:"dashscopeKey"`
	}
	if err := json.Unmarshal([]byte(setOut), &setRes); err != nil || !setRes.OK || setRes.Region != "singapore" || setRes.EmbeddingModel != config.DefaultEmbeddingModel || !setRes.DashScopeKey {
		t.Fatalf("set result = %+v, %v (%s)", setRes, err, setOut)
	}
	if string(store.values[config.DashScopeKeyRef]) != dashscope {
		t.Fatalf("keys stored under %v", store.values)
	}

	// Retired `--key deepseek` and invalid values are rejected without modifying saved settings.
	if _, err := runAssistantCLI(t, store, home, "x\r\n", "set", "--key", "deepseek", "--json"); err == nil {
		t.Fatal("retired --key deepseek was accepted")
	}
	if _, err := runAssistantCLI(t, store, home, "\r\n", "set", "--key", "dashscope", "--json"); err == nil {
		t.Fatal("empty dashscope key was accepted")
	}
	if _, err := runAssistantCLI(t, store, home, "", "set", "--region", "mars", "--key", "none", "--json"); err == nil {
		t.Fatal("unknown region accepted")
	}

	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	settings, err := config.ParseSettings(data)
	if err != nil || !settings.Assistant.Connected || settings.Assistant.Model != "gpt-5.3-codex" || settings.Assistant.Region != "singapore" || settings.Assistant.Provider != "" || strings.Contains(string(data), "deepseek") || !strings.Contains(string(data), "# keep me") || !strings.Contains(string(data), "publicBaseUrl") {
		t.Fatalf("settings.yaml = %s, %v", data, err)
	}
}
