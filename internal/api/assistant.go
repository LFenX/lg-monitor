// Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor

package api

import (
	"context"
	"net/http"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"
)

func (s *Server) assistant(w http.ResponseWriter, r *http.Request, request Request) {
	if principal, ok := CurrentPrincipal(r.Context()); ok && principal.Guest {
		writeError(w, 403, "guest_codex_forbidden", "内网只读访客模式下无法使用 Codex CLI 驱动的波西米亚")
		return
	}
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
	if utf8.RuneCountInString(input.DeviceID) > 80 || strings.ContainsAny(input.DeviceID, " \t\r\n/") {
		writeError(w, 400, "invalid_request", "deviceId 格式无效")
		return
	}
	if utf8.RuneCountInString(input.Model) > 200 || strings.ContainsAny(input.Model, " \t\r\n") {
		writeError(w, 400, "invalid_request", "model 格式无效")
		return
	}
	switch input.Lang {
	case "", "zh", "en":
	default:
		writeError(w, 400, "invalid_request", "lang 无效，仅支持 zh 或 en")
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
	if _, ok := w.(http.Flusher); !ok {
		writeError(w, 500, "internal_error", "当前连接不支持流式响应")
		return
	}
	tools, err := s.assistantToolbox(r)
	if err != nil {
		s.failure(w, AssistantChat, err)
		return
	}
	principal, hasPrincipal := CurrentPrincipal(r.Context())
	question := strings.TrimSpace(input.Messages[len(input.Messages)-1].Text)
	if qr := []rune(question); len(qr) > 240 {
		question = string(qr[:240]) + "…"
	}
	run, err := s.runs.Start(principal, hasPrincipal, strings.TrimSpace(input.DeviceID), question, func(runCtx context.Context, emit func(string, any) error) error {
		return s.options.Assistant(runCtx, input, tools, emit)
	})
	if err != nil {
		s.failure(w, AssistantChat, err)
		return
	}
	s.streamAssistantRun(w, r, run, 0)
}

func (s *Server) assistantRunEvents(w http.ResponseWriter, r *http.Request, request Request) {
	if principal, ok := CurrentPrincipal(r.Context()); ok && principal.Guest {
		writeError(w, 403, "guest_codex_forbidden", "内网只读访客模式下无法订阅波西米亚会话")
		return
	}
	runID := strings.TrimSpace(request.Params["id"])
	var run *assistantRun
	if runID == "active" {
		run = s.runs.Active()
	} else {
		run = s.runs.Get(runID)
	}
	if run == nil {
		writeError(w, 404, "run_not_found", "该会话已结束或不存在")
		return
	}
	if request.Query.Get("activeOnly") == "1" {
		run.mu.Lock()
		isDone := run.done
		run.mu.Unlock()
		if isDone {
			w.WriteHeader(http.StatusNoContent)
			return
		}
	}
	if _, ok := w.(http.Flusher); !ok {
		writeError(w, 500, "internal_error", "当前连接不支持流式响应")
		return
	}
	afterSeq := int64(0)
	if raw := strings.TrimSpace(request.Query.Get("after")); raw != "" {
		if parsed, err := strconv.ParseInt(raw, 10, 64); err == nil && parsed > 0 {
			afterSeq = parsed
		}
	}
	s.streamAssistantRun(w, r, run, afterSeq)
}

func (s *Server) assistantRunCancel(w http.ResponseWriter, r *http.Request, request Request) {
	if principal, ok := CurrentPrincipal(r.Context()); ok && principal.Guest {
		writeError(w, 403, "guest_codex_forbidden", "内网只读访客模式下无法停止波西米亚会话")
		return
	}
	runID := strings.TrimSpace(request.Params["id"])
	var run *assistantRun
	if runID == "active" {
		run = s.runs.Active()
	} else {
		run = s.runs.Get(runID)
	}
	if run == nil {
		writeError(w, 404, "run_not_found", "该会话已结束或不存在")
		return
	}
	run.Cancel()
	writeJSON(w, 200, Confirmation{OK: true, Message: "已请求停止"})
}

func (s *Server) assistantRunSteer(w http.ResponseWriter, r *http.Request, request Request) {
	if principal, ok := CurrentPrincipal(r.Context()); ok && principal.Guest {
		writeError(w, 403, "guest_codex_forbidden", "内网只读访客模式下无法引导波西米亚会话")
		return
	}
	var input AssistantSteerInput
	if err := DecodeBody(request.Body, &input); err != nil {
		s.failure(w, AssistantRunSteer, err)
		return
	}
	text := strings.TrimSpace(input.Text)
	if text == "" || utf8.RuneCountInString(text) > 32000 {
		writeError(w, 400, "invalid_request", "引导内容需为 1～32000 个字符")
		return
	}
	runID := strings.TrimSpace(request.Params["id"])
	var run *assistantRun
	if runID == "active" {
		run = s.runs.Active()
	} else {
		run = s.runs.Get(runID)
	}
	if run == nil {
		writeError(w, 404, "run_not_found", "该会话已结束或不存在")
		return
	}
	if err := run.Steer(r.Context(), text); err != nil {
		s.failure(w, AssistantRunSteer, err)
		return
	}
	writeJSON(w, 200, Confirmation{OK: true, Message: "已实时接续当前对话"})
}

// streamAssistantRun tails a detached run's ordered event log over SSE.
// Closing the HTTP connection unsubscribes quietly without cancelling the underlying Codex execution.
func (s *Server) streamAssistantRun(w http.ResponseWriter, r *http.Request, run *assistantRun, afterSeq int64) {
	flusher := w.(http.Flusher)
	w.Header().Set("Content-Type", "text/event-stream; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("X-Accel-Buffering", "no")
	w.WriteHeader(http.StatusOK)

	wake, unsub := run.subscribe()
	defer unsub()

	keepalive := time.NewTicker(20 * time.Second)
	defer keepalive.Stop()

	setDeadline := func() {
		nowFn := s.options.Now
		if nowFn == nil {
			nowFn = time.Now
		}
		_ = http.NewResponseController(w).SetWriteDeadline(nowFn().Add(10 * time.Second))
	}

	writeBatch := func(batch []assistantRunEvent) bool {
		if len(batch) == 0 {
			return true
		}
		buf := getAPIBuf()
		for _, ev := range batch {
			frame := ev.Frame
			if len(frame) == 0 {
				frame = formatSSEFrame(uint64(ev.Seq), ev.Event, ev.Data)
			}
			_, _ = buf.Write(frame)
		}
		setDeadline()
		_, err := w.Write(buf.Bytes())
		putAPIBuf(buf)
		if err != nil {
			return false
		}
		flusher.Flush()
		return true
	}

	cursor := afterSeq
	for {
		batch, done := run.readAfter(cursor)
		if len(batch) > 0 {
			if !writeBatch(batch) {
				return
			}
			cursor = batch[len(batch)-1].Seq
		}
		if done {
			// Re-check once after done in case a terminal event raced right before done flipped.
			finalBatch, _ := run.readAfter(cursor)
			if len(finalBatch) > 0 {
				if !writeBatch(finalBatch) {
					return
				}
				cursor = finalBatch[len(finalBatch)-1].Seq
			}
			return
		}
		select {
		case <-r.Context().Done():
			return
		case <-wake:
		case <-keepalive.C:
			if s.options.Auth != nil {
				if s.options.Auth.CheckHost(r) != nil {
					return
				}
				if _, found, err := s.options.Auth.authenticate(r); err != nil || !found {
					return
				}
			}
			setDeadline()
			if _, err := w.Write(assistantKeepaliveFrame); err != nil {
				return
			}
			flusher.Flush()
		}
	}
}

var assistantKeepaliveFrame = []byte(": keepalive\n\n")
