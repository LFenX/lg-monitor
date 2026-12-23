// Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor

package api

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"slices"
	"strings"
	"sync/atomic"
	"time"
	"unicode/utf8"

	"github.com/modelcontextprotocol/go-sdk/mcp"
)

// AssistantWithout lists MCP tools 波西米亚 does not receive during chat.
// Now powered by local Codex CLI, 波西米亚 can inspect local processes/ports and add monitors directly;
// only whole-file raw config overwrites and its own engine configuration stay outside chat turns.
var AssistantWithout = []string{
	"start_here", "put_config", "get_assistant", "configure_assistant",
}

// AssistantConfirm lists tools that delete, revoke, reach outside this computer or interrupt a service:
// the person approves each call in the chat before it runs.
var AssistantConfirm = []string{
	"remove_monitor", "delete_board", "delete_dashboard", "delete_template", "delete_silence",
	"lan_configure", "lan_approve", "lan_grant", "lan_revoke", "restart_service", "delete_department",
	"create_team", "invite_team_member", "remove_team_member", "create_share", "update_share", "revoke_share",
	"join_team", "leave_team", "change_team_address", "test_notifier", "feishu_test_chat", "feishu_save_chat",
}

// assistantApprovalWait bounds how long a proposed step waits for the person before it counts as declined.
const assistantApprovalWait = 5 * time.Minute

// assistantQuestionWait gives the person generous time to answer a Bohemia question card without terminating the turn.
const assistantQuestionWait = 30 * time.Minute

// AssistantTool is an MCP tool as 波西米亚 is offered it.
type AssistantTool struct {
	Name, Description string
	Schema            map[string]any
	ReadOnly, Confirm bool
}

// AssistantApprovalResult captures the person's response to a confirmation card.
type AssistantApprovalResult struct {
	Approved bool
	Scope    string // "once" (default) or "session"
}

// AssistantQuestionResult captures the person's response to a Bohemia question card.
type AssistantQuestionResult struct {
	Answers   map[string][]string `json:"answers,omitempty"`
	Cancelled bool                `json:"cancelled,omitempty"`
	TimedOut  bool                `json:"timedOut,omitempty"`
}

// AssistantToolbox runs MCP tools for one assistant turn with the asking page's own credentials.
type AssistantToolbox interface {
	Tools() []AssistantTool
	// Call returns the tool's JSON result, or its error, the way an MCP client would see it.
	Call(ctx context.Context, name string, arguments json.RawMessage) (output string, failed bool)
	// Approval registers a step the person must confirm; wait blocks until they answer, the time runs out or ctx ends.
	Approval() (id string, wait func(ctx context.Context) AssistantApprovalResult)
}

// AssistantQuestioner is optionally implemented by a server-backed toolbox to wait on interactive question cards.
type AssistantQuestioner interface {
	Question() (id string, expiresAt int64, wait func(ctx context.Context) AssistantQuestionResult)
	RegisterQuestion(id string, onAnswer func(AssistantQuestionResult)) (cleanup func())
	ResolveQuestion(id string, res AssistantQuestionResult) bool
}

// AssistantApprovalBridge is optionally implemented by a server-backed toolbox to relay confirmations
// across devices (registering remote confirm IDs on the caller, and delivering answers to local waiters on the target).
type AssistantApprovalBridge interface {
	RegisterApproval(id string, onAnswer func(AssistantApprovalResult)) (cleanup func())
	ResolveApproval(id string, res AssistantApprovalResult) bool
}

type pendingApproval struct {
	decide func(AssistantApprovalResult) bool
}

type pendingQuestion struct {
	answer func(AssistantQuestionResult) bool
}

type assistantToolbox struct {
	server *Server
	origin *http.Request
	tools  []mcpTool
}

// snapshotOriginRequest captures only the request metadata reenter needs so a detached background
// assistant run never touches the completed HTTP request object.
func snapshotOriginRequest(origin *http.Request) *http.Request {
	return &http.Request{
		Host:       origin.Host,
		RemoteAddr: origin.RemoteAddr,
		Header:     origin.Header.Clone(),
	}
}

func (s *Server) assistantToolbox(origin *http.Request) (*assistantToolbox, error) {
	all, err := compiledMCPTools()
	if err != nil {
		return nil, err
	}
	box := &assistantToolbox{server: s, origin: snapshotOriginRequest(origin)}
	for _, tool := range all {
		if !slices.Contains(AssistantWithout, tool.binding.name) {
			box.tools = append(box.tools, tool)
		}
	}
	return box, nil
}

// LocalAssistantToolbox builds a toolbox authenticated with this server's local owner session,
// used when executing same-account remote Bohemia jobs on this computer.
func (s *Server) LocalAssistantToolbox() (AssistantToolbox, error) {
	req, err := http.NewRequest(http.MethodPost, "http://127.0.0.1/api/v1/assistant/chat", nil)
	if err != nil {
		return nil, err
	}
	req.Host = "127.0.0.1"
	req.RemoteAddr = "127.0.0.1:0"
	req.Header.Set("Authorization", "Bearer "+s.options.Auth.local.Value)
	return s.assistantToolbox(req)
}

func (t *assistantToolbox) Tools() []AssistantTool {
	tools := make([]AssistantTool, 0, len(t.tools))
	for _, tool := range t.tools {
		tools = append(tools, AssistantTool{Name: tool.binding.name, Description: tool.binding.description, Schema: tool.schema,
			ReadOnly: tool.readOnly, Confirm: slices.Contains(AssistantConfirm, tool.binding.name)})
	}
	return tools
}

func (t *assistantToolbox) Call(ctx context.Context, name string, arguments json.RawMessage) (string, bool) {
	for _, tool := range t.tools {
		if tool.binding.name != name {
			continue
		}
		result := tool.run(ctx, MCPCallerFunc(func(ctx context.Context, op Operation, input Request) (MCPResponse, error) {
			return t.server.reenter(ctx, t.origin, "assistant", op, input)
		}), arguments)
		text := ""
		for _, content := range result.Content {
			if value, ok := content.(*mcp.TextContent); ok {
				text += value.Text
			}
		}
		return text, result.IsError
	}
	data, _ := json.Marshal(map[string]any{"error": map[string]string{"code": "unknown_tool", "message": "没有名为 " + name + " 的工具"}})
	return string(data), true
}

func (t *assistantToolbox) Approval() (string, func(context.Context) AssistantApprovalResult) {
	random := make([]byte, 16)
	_, _ = rand.Read(random)
	id := hex.EncodeToString(random)
	answer := make(chan AssistantApprovalResult, 1)
	t.server.approvals.Store(id, &pendingApproval{
		decide: func(res AssistantApprovalResult) bool {
			select {
			case answer <- res:
				return true
			default:
				return false
			}
		},
	})
	return id, func(ctx context.Context) AssistantApprovalResult {
		defer t.server.approvals.Delete(id)
		timer := time.NewTimer(assistantApprovalWait)
		defer timer.Stop()
		select {
		case result := <-answer:
			return result
		case <-timer.C:
			return AssistantApprovalResult{}
		case <-ctx.Done():
			return AssistantApprovalResult{}
		}
	}
}

// RegisterApproval installs a custom callback (such as a remote relay forwarder) under id.
func (t *assistantToolbox) RegisterApproval(id string, onAnswer func(AssistantApprovalResult)) func() {
	var once atomic.Bool
	t.server.approvals.Store(id, &pendingApproval{
		decide: func(res AssistantApprovalResult) bool {
			if !once.CompareAndSwap(false, true) {
				return false
			}
			if onAnswer != nil {
				go onAnswer(res)
			}
			return true
		},
	})
	return func() { t.server.approvals.Delete(id) }
}

// ResolveApproval delivers a decision directly to a pending local waiter, returning false if unknown or already answered.
func (t *assistantToolbox) ResolveApproval(id string, res AssistantApprovalResult) bool {
	value, ok := t.server.approvals.Load(id)
	if !ok {
		return false
	}
	if res.Scope == "" {
		res.Scope = "once"
	}
	return value.(*pendingApproval).decide(res)
}

// Question registers an interactive Bohemia question card and waits up to assistantQuestionWait for the user's answer.
func (t *assistantToolbox) Question() (string, int64, func(context.Context) AssistantQuestionResult) {
	random := make([]byte, 16)
	_, _ = rand.Read(random)
	id := hex.EncodeToString(random)
	nowFn := t.server.options.Now
	if nowFn == nil {
		nowFn = time.Now
	}
	expiresAt := nowFn().Add(assistantQuestionWait).UnixMilli()
	answer := make(chan AssistantQuestionResult, 1)
	t.server.questions.Store(id, &pendingQuestion{
		answer: func(res AssistantQuestionResult) bool {
			select {
			case answer <- res:
				return true
			default:
				return false
			}
		},
	})
	return id, expiresAt, func(ctx context.Context) AssistantQuestionResult {
		defer t.server.questions.Delete(id)
		timer := time.NewTimer(assistantQuestionWait)
		defer timer.Stop()
		select {
		case result := <-answer:
			return result
		case <-timer.C:
			return AssistantQuestionResult{TimedOut: true}
		case <-ctx.Done():
			return AssistantQuestionResult{Cancelled: true}
		}
	}
}

// RegisterQuestion installs a custom callback under id.
func (t *assistantToolbox) RegisterQuestion(id string, onAnswer func(AssistantQuestionResult)) func() {
	var once atomic.Bool
	t.server.questions.Store(id, &pendingQuestion{
		answer: func(res AssistantQuestionResult) bool {
			if !once.CompareAndSwap(false, true) {
				return false
			}
			if onAnswer != nil {
				go onAnswer(res)
			}
			return true
		},
	})
	return func() { t.server.questions.Delete(id) }
}

// ResolveQuestion delivers an answer directly to a pending local question waiter.
func (t *assistantToolbox) ResolveQuestion(id string, res AssistantQuestionResult) bool {
	value, ok := t.server.questions.Load(id)
	if !ok {
		return false
	}
	return value.(*pendingQuestion).answer(res)
}

// AssistantDecision answers a step 波西米亚 proposed in the chat.
type AssistantDecision struct {
	ID      string `json:"id" jsonschema:"minLength=1,maxLength=64" jsonschema_description:"confirm 事件里的 id。"`
	Approve bool   `json:"approve" jsonschema_description:"true 执行，false 不执行。"`
	Scope   string `json:"scope,omitempty" jsonschema:"enum=,enum=once,enum=session" jsonschema_description:"可选范围：once（仅本次，默认）或 session（本次对话同类操作直接放行）。"`
}

// AssistantQuestionReply submits the person's answers to a Bohemia question card.
type AssistantQuestionReply struct {
	ID      string              `json:"id" jsonschema:"minLength=1,maxLength=64" jsonschema_description:"question 事件里的 id。"`
	Answers map[string][]string `json:"answers,omitempty" jsonschema_description:"按问题 id 映射到用户选择或输入的回答列表。"`
	Cancel  bool                `json:"cancel,omitempty" jsonschema_description:"true 表示跳过这次提问，不强制继续回答。"`
}

// AssistantSteerInput steers an active Codex turn mid-flight without aborting it.
type AssistantSteerInput struct {
	Text string `json:"text" jsonschema:"minLength=1,maxLength=32000" jsonschema_description:"实时发给当前运行中回合的引导或补充指令。"`
}

func (s *Server) assistantDecide(w http.ResponseWriter, r *http.Request, request Request) {
	if principal, ok := CurrentPrincipal(r.Context()); ok && principal.Guest {
		writeError(w, 403, "guest_codex_forbidden", "内网只读访客模式下无法审批波西米亚操作")
		return
	}
	var input AssistantDecision
	if err := DecodeBody(request.Body, &input); err != nil {
		s.failure(w, AssistantConfirmStep, err)
		return
	}
	value, ok := s.approvals.Load(input.ID)
	if !ok {
		writeError(w, 404, "approval_expired", "这一步已经过期或已经回答过了，请让波西米亚重新提出")
		return
	}
	scope := input.Scope
	if scope == "" {
		scope = "once"
	}
	if value.(*pendingApproval).decide(AssistantApprovalResult{Approved: input.Approve, Scope: scope}) {
		writeJSON(w, 200, Confirmation{OK: true, Message: "已收到"})
		return
	}
	writeError(w, 409, "approval_answered", "这一步已经回答过了")
}

func (s *Server) assistantAnswerQuestion(w http.ResponseWriter, r *http.Request, request Request) {
	if principal, ok := CurrentPrincipal(r.Context()); ok && principal.Guest {
		writeError(w, 403, "guest_codex_forbidden", "内网只读访客模式下无法回答波西米亚提问")
		return
	}
	var input AssistantQuestionReply
	if err := DecodeBody(request.Body, &input); err != nil {
		s.failure(w, AssistantAnswerQuestion, err)
		return
	}
	id := strings.TrimSpace(input.ID)
	if id == "" || utf8.RuneCountInString(id) > 64 {
		writeError(w, 400, "invalid_request", "question id 无效")
		return
	}
	cleaned := map[string][]string{}
	totalAnswers := 0
	if !input.Cancel {
		if len(input.Answers) > 12 {
			writeError(w, 400, "invalid_request", "单次最多回答 12 个问题")
			return
		}
		for qid, list := range input.Answers {
			key := strings.TrimSpace(qid)
			if key == "" || utf8.RuneCountInString(key) > 64 {
				writeError(w, 400, "invalid_request", "问题编号无效")
				return
			}
			if len(list) > 16 {
				writeError(w, 400, "invalid_request", "单个问题最多提交 16 项回答")
				return
			}
			vals := make([]string, 0, len(list))
			for _, raw := range list {
				trimmed := strings.TrimSpace(raw)
				if trimmed == "" {
					continue
				}
				if utf8.RuneCountInString(trimmed) > 4000 {
					writeError(w, 400, "invalid_request", "单条回答不能超过 4000 个字符")
					return
				}
				vals = append(vals, trimmed)
			}
			if len(vals) > 0 {
				cleaned[key] = vals
				totalAnswers += len(vals)
			}
		}
		if totalAnswers == 0 {
			writeError(w, 400, "invalid_request", "请至少选择一个选项或输入回答")
			return
		}
	}
	value, ok := s.questions.Load(id)
	if !ok {
		writeError(w, 404, "question_expired", "这条提问已经过期或已经回答过了")
		return
	}
	if value.(*pendingQuestion).answer(AssistantQuestionResult{Answers: cleaned, Cancelled: input.Cancel}) {
		msg := "已收到回答"
		if input.Cancel {
			msg = "已跳过提问"
		}
		writeJSON(w, 200, Confirmation{OK: true, Message: msg})
		return
	}
	writeError(w, 409, "question_answered", "这条提问已经回答过了")
}
