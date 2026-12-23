// Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor

// Package codex bridges lgmon's Bohemia assistant to the local OpenAI Codex CLI
// over its native app-server JSON-RPC 2.0 stdio protocol.
package codex

import (
	"context"
	"encoding/json"
)

// LaunchConfig describes how to locate and launch the local Codex CLI.
type LaunchConfig struct {
	BinaryPath string
	CodexHome  string
	WorkDir    string
	Proxy      string
}

// ModelInfo describes one model advertised by the local Codex CLI.
type ModelInfo struct {
	ID            string   `json:"id"`
	DisplayName   string   `json:"displayName,omitempty"`
	Description   string   `json:"description,omitempty"`
	DefaultEffort string   `json:"defaultEffort,omitempty"`
	Efforts       []string `json:"efforts,omitempty"`
	IsDefault     bool     `json:"isDefault,omitempty"`
}

// ProbeResult captures the health, identity, and model catalog of the local Codex CLI.
type ProbeResult struct {
	Installed     bool        `json:"installed"`
	LoggedIn      bool        `json:"loggedIn"`
	AuthMode      string      `json:"authMode,omitempty"`
	Account       string      `json:"account,omitempty"`
	Version       string      `json:"version,omitempty"`
	BinaryPath    string      `json:"binaryPath,omitempty"`
	CodexHome     string      `json:"codexHome,omitempty"`
	DefaultModel  string      `json:"defaultModel,omitempty"`
	DefaultEffort string      `json:"defaultEffort,omitempty"`
	Models        []ModelInfo `json:"models,omitempty"`
	Problem       string      `json:"problem,omitempty"`
}

// DynamicTool defines an lgmon-native tool registered on a Codex thread via app-server dynamicTools.
type DynamicTool struct {
	Name        string         `json:"name"`
	Description string         `json:"description"`
	InputSchema map[string]any `json:"inputSchema"`
}

// TurnRequest configures a single Bohemia turn executed on the local Codex CLI.
type TurnRequest struct {
	Launch                LaunchConfig
	ThreadID              string
	FallbackPrompt        string
	Prompt                string
	DeveloperInstructions string
	Model                 string
	ReasoningEffort       string
	Sandbox               string // read-only | workspace-write | danger-full-access
	ApprovalPolicy        string // on-request | untrusted | never
	DynamicTools          []DynamicTool
}

// ApprovalResponse answers a Codex command, file change, or permission approval request.
type ApprovalResponse struct {
	Approved bool
	Scope    string // "once" | "session"
}

// CommandEvent describes a local shell command run by Codex.
type CommandEvent struct {
	ID             string
	Command        string
	DisplayCommand string
	ActionKind     string // shell | read | search | list
	Cwd            string
	Output         string
	OutputDelta    string
	ExitCode       *int
	DurationMs     int64
	State          string // running | done | failed | declined
}

// FileChangeEntry describes a single file touched by Codex.
type FileChangeEntry struct {
	Path     string `json:"path"`
	Kind     string `json:"kind"` // add | update | delete | rename
	MovePath string `json:"movePath,omitempty"`
	Diff     string `json:"diff,omitempty"`
}

// FileChangeEvent reports a file patch item from Codex.
type FileChangeEvent struct {
	ID      string
	Changes []FileChangeEntry
	State   string // running | done | failed | declined
}

// PlanStep is one step in Codex's live execution plan.
type PlanStep struct {
	Step   string `json:"step"`
	Status string `json:"status"` // pending | inProgress | completed
}

// PlanEvent is emitted whenever Codex updates its turn plan.
type PlanEvent struct {
	Explanation string     `json:"explanation,omitempty"`
	Steps       []PlanStep `json:"steps"`
}

// TokenUsage reports live context and token telemetry from Codex.
type TokenUsage struct {
	InputTokens       int64 `json:"inputTokens"`
	CachedInputTokens int64 `json:"cachedInputTokens"`
	OutputTokens      int64 `json:"outputTokens"`
	ReasoningTokens   int64 `json:"reasoningTokens"`
	TotalTokens       int64 `json:"totalTokens"`
	ContextWindow     int64 `json:"contextWindow,omitempty"`
}

// ApprovalRequest describes an interactive confirmation raised by Codex.
type ApprovalRequest struct {
	Kind    string // command | file_change | permissions
	CallID  string
	Command string
	Cwd     string
	Reason  string
	Summary string
	Files   []string
}

// UserInputOption defines a single selectable choice inside a Codex question card.
type UserInputOption struct {
	Label       string `json:"label"`
	Description string `json:"description,omitempty"`
}

// UserInputQuestion defines one structured question asked by Codex or Bohemia.
type UserInputQuestion struct {
	ID          string            `json:"id"`
	Header      string            `json:"header,omitempty"`
	Question    string            `json:"question"`
	IsOther     bool              `json:"isOther,omitempty"`
	IsSecret    bool              `json:"isSecret,omitempty"`
	MultiSelect bool              `json:"multiSelect,omitempty"`
	Options     []UserInputOption `json:"options,omitempty"`
}

// UserInputRequest describes an interactive item/tool/requestUserInput request from Codex.
type UserInputRequest struct {
	CallID     string              `json:"callId,omitempty"`
	Title      string              `json:"title,omitempty"`
	Questions  []UserInputQuestion `json:"questions"`
	IsBlocking bool                `json:"isBlocking,omitempty"`
}

// UserInputResponse carries the user's selected or typed answers keyed by question ID.
type UserInputResponse struct {
	Answers   map[string][]string `json:"answers,omitempty"`
	Cancelled bool                `json:"cancelled,omitempty"`
}

// MCPToolEvent describes a third-party/built-in MCP tool invoked directly by Codex.
type MCPToolEvent struct {
	ID         string
	Server     string
	Tool       string
	Arguments  string
	Output     string
	DurationMs int64
	State      string // running | done | failed
}

// DynamicToolResult is returned to Codex after lgmon runs a registered dynamic tool.
type DynamicToolResult struct {
	Output  string
	Success bool
}

// Callbacks receives real-time coding-agent events during a Codex turn.
type Callbacks struct {
	OnThreadReady     func(threadID, version, model string) error
	OnTurnStarted     func(steer func(ctx context.Context, text string) error)
	OnRecovery        func(reason string) error
	OnReasoning       func(id, delta, text, state string) error
	OnCommentary      func(id, delta, text, state string) error
	OnTextDelta       func(id, delta string) error
	OnCommand         func(ev CommandEvent) error
	OnFileChange      func(ev FileChangeEvent) error
	OnPlan            func(ev PlanEvent) error
	OnMCPTool         func(ev MCPToolEvent) error
	OnWebSearch       func(id, query, state string) error
	OnTokenUsage      func(usage TokenUsage) error
	OnDynamicToolCall func(ctx context.Context, callID, name string, args json.RawMessage) DynamicToolResult
	OnApproval        func(ctx context.Context, req ApprovalRequest) ApprovalResponse
	OnUserInput       func(ctx context.Context, req UserInputRequest) UserInputResponse
}

// Runtime abstracts local Codex CLI probing and turn execution so tests use a fake implementation.
type Runtime interface {
	Probe(ctx context.Context, cfg LaunchConfig) (ProbeResult, error)
	RunTurn(ctx context.Context, req TurnRequest, cb Callbacks) error
}
