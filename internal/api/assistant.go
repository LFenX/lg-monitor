// Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor

package api

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"sync"
	"time"
	"unicode/utf8"
)

// assistantSlots bounds concurrent local Codex conversations so one machine is not overwhelmed.
var assistantSlots = make(chan struct{}, 3)

func (s *Server) assistant(w http.ResponseWriter, r *http.Request, request Request) {
	if s.options.Assistant == nil {
		writeError(w, 503, "assistant_unavailable", "AI 助手在这个角色上不可用")
		return
	}
	var input AssistantInput
	if err := DecodeBody(request.Body, &input); err != nil {
		s.failure(w, AssistantChat, err)
		return
	}
	if len(input.Messages) == 0 || len(input.Messages) > 40 || input.Messages[len(input.Messages)-1].Role != "user" {
		writeError(w, 400, "invalid_request", "messages 需要 1～40 条，且最后一条必须是 user")
		return
	}
	if input.Page != nil && (utf8.RuneCountInString(input.Page.Path) > 300 || utf8.RuneCountInString(input.Page.Title) > 200) {
		writeError(w, 400, "invalid_request", "page.path 最多 300 个字符，page.title 最多 200 个字符")
		return
	}
	if utf8.RuneCountInString(input.ThreadID) > 128 || strings.ContainsAny(input.ThreadID, " \t\r\n") {
		writeError(w, 400, "invalid_request", "threadId 格式无效")
		return
	}
	if utf8.RuneCountInString(input.Model) > 200 || strings.ContainsAny(input.Model, " \t\r\n") {
		writeError(w, 400, "invalid_request", "model 格式无效")
		return
	}
	switch input.ReasoningEffort {
	case "", "none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra", "persistent":
	default:
		writeError(w, 400, "invalid_request", "reasoningEffort 无效")
		return
	}
	switch input.Sandbox {
	case "", "read-only", "workspace-write", "danger-full-access":
	default:
		writeError(w, 400, "invalid_request", "sandbox 无效")
		return
	}
	switch input.ApprovalPolicy {
	case "", "on-request", "untrusted", "never":
	default:
		writeError(w, 400, "invalid_request", "approvalPolicy 无效")
		return
	}
	for _, message := range input.Messages {
		if (message.Role != "user" && message.Role != "assistant") || strings.TrimSpace(message.Text) == "" || utf8.RuneCountInString(message.Text) > 32000 {
			writeError(w, 400, "invalid_request", "每条消息的 role 必须是 user 或 assistant，text 为 1～32000 个字符")
			return
		}
	}
	flusher, ok := w.(http.Flusher)
	if !ok {
		writeError(w, 500, "internal_error", "当前连接不支持流式响应")
		return
	}
	select {
	case assistantSlots <- struct{}{}:
		defer func() { <-assistantSlots }()
	default:
		writeError(w, 429, "assistant_busy", "波西米亚正在处理其他对话，请稍后再试")
		return
	}
	tools, err := s.assistantToolbox(r)
	if err != nil {
		s.failure(w, AssistantChat, err)
		return
	}
	// Waiting for the person to approve a command or tool step counts toward this limit too.
	ctx, cancel := context.WithTimeout(r.Context(), 20*time.Minute)
	defer cancel()
	w.Header().Set("Content-Type", "text/event-stream; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("X-Accel-Buffering", "no")
	w.WriteHeader(http.StatusOK)
	var mu sync.Mutex
	emit := func(event string, data any) error {
		encoded, err := json.Marshal(data)
		if err != nil {
			return fmt.Errorf("编码助手事件失败：%w", err)
		}
		mu.Lock()
		defer mu.Unlock()
		if _, err := fmt.Fprintf(w, "event: %s\ndata: %s\n\n", event, encoded); err != nil {
			return err
		}
		flusher.Flush()
		return nil
	}
	if err := s.options.Assistant(ctx, input, tools, emit); err != nil {
		message := "波西米亚暂时无法回答，请检查本机 Codex CLI 与服务日志"
		var fault *Fault
		if errors.As(err, &fault) {
			message = fault.Message
		} else if ctx.Err() == nil {
			s.options.Logger.Error("Assistant turn failed", "error", err)
		}
		_ = emit("error", map[string]string{"message": message})
		return
	}
	_ = emit("done", map[string]bool{"ok": true})
}
