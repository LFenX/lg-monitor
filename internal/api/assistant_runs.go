// Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor

package api

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"sync"
	"sync/atomic"
	"time"
)

const (
	assistantMaxConcurrentRuns = 4
	assistantRunTimeout        = 45 * time.Minute
	assistantRunRetain         = 30 * time.Minute
	assistantRunMaxStored      = 24
	assistantRunMaxEvents      = 32768
	assistantRunMaxCmdOutput   = 128 * 1024
)

type assistantRunEvent struct {
	Seq   int64
	Event string
	Data  json.RawMessage
	Frame []byte
}

func extractCommandDelta(data any) (id, delta, state string, direct bool) {
	switch m := data.(type) {
	case map[string]any:
		id, _ = m["id"].(string)
		delta, _ = m["outputDelta"].(string)
		state, _ = m["state"].(string)
		return id, delta, state, true
	case map[string]string:
		return m["id"], m["outputDelta"], m["state"], true
	}
	return "", "", "", false
}

type assistantRunCtxKey struct{}

// RegisterRunSteerer binds or clears a live Codex turn/steer handler for the currently executing detached run.
func RegisterRunSteerer(ctx context.Context, steer func(context.Context, string) error) {
	if ctx == nil {
		return
	}
	if run, ok := ctx.Value(assistantRunCtxKey{}).(*assistantRun); ok && run != nil {
		run.setSteerer(steer)
	}
}

type assistantRun struct {
	id        string
	deviceID  string
	question  string
	startedAt int64
	cancel    context.CancelFunc
	cancelled atomic.Bool
	now       func() time.Time
	logger    *slog.Logger

	mu         sync.Mutex
	events     []assistantRunEvent
	cmdBytes   map[string]int
	steerFn    func(context.Context, string) error
	steerSeq   int64
	done       bool
	finishedAt time.Time
	subs       map[chan struct{}]struct{}
}

func (r *assistantRun) emit(event string, data any) error {
	// Fast path: check per-command stdout byte cap directly on map payloads before JSON marshaling,
	// avoiding both marshal->unmarshal round-trips and wasted marshaling on dropped overflow chunks.
	var directCmd bool
	if event == "command" {
		id, delta, state, ok := extractCommandDelta(data)
		if ok {
			directCmd = true
			if id != "" && delta != "" && state == "running" {
				r.mu.Lock()
				if r.done {
					r.mu.Unlock()
					return nil
				}
				if r.cmdBytes == nil {
					r.cmdBytes = map[string]int{}
				}
				if r.cmdBytes[id] >= assistantRunMaxCmdOutput {
					r.mu.Unlock()
					return nil
				}
				r.cmdBytes[id] += len(delta)
				r.mu.Unlock()
			}
		}
	}
	encoded, err := json.Marshal(data)
	if err != nil {
		return fmt.Errorf("编码助手事件失败：%w", err)
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.done {
		return nil
	}
	// Fallback for non-map struct command payloads in tests.
	if event == "command" && !directCmd {
		var cmd struct {
			ID          string `json:"id"`
			OutputDelta string `json:"outputDelta"`
			State       string `json:"state"`
		}
		if json.Unmarshal(encoded, &cmd) == nil && cmd.ID != "" && cmd.OutputDelta != "" && cmd.State == "running" {
			if r.cmdBytes == nil {
				r.cmdBytes = map[string]int{}
			}
			if r.cmdBytes[cmd.ID] >= assistantRunMaxCmdOutput {
				return nil
			}
			r.cmdBytes[cmd.ID] += len(cmd.OutputDelta)
		}
	}
	if len(r.events) < assistantRunMaxEvents {
		seq := int64(len(r.events) + 1)
		r.events = append(r.events, assistantRunEvent{
			Seq:   seq,
			Event: event,
			Data:  encoded,
			Frame: formatSSEFrame(uint64(seq), event, encoded),
		})
	}
	r.wakeLocked()
	return nil
}

func (r *assistantRun) finish(err error, at time.Time) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.done {
		return
	}
	hasTerminal := len(r.events) > 0 && (r.events[len(r.events)-1].Event == "done" || r.events[len(r.events)-1].Event == "error")
	if !hasTerminal {
		var event string
		var payload any
		switch {
		case err == nil:
			event = "done"
			payload = map[string]bool{"ok": true}
		case r.cancelled.Load():
			event = "done"
			payload = map[string]bool{"ok": false, "cancelled": true}
		default:
			message := "波西米亚暂时无法回答，请检查本机 Codex CLI 与服务日志"
			var fault *Fault
			if errors.As(err, &fault) && fault.Message != "" {
				message = fault.Message
			} else if r.logger != nil && !errors.Is(err, context.Canceled) {
				r.logger.Error("Assistant turn failed", "error", err)
			}
			event = "error"
			payload = map[string]string{"message": message}
		}
		if encoded, merr := json.Marshal(payload); merr == nil {
			seq := int64(len(r.events) + 1)
			r.events = append(r.events, assistantRunEvent{Seq: seq, Event: event, Data: encoded, Frame: formatSSEFrame(uint64(seq), event, encoded)})
		}
	}
	r.done = true
	r.finishedAt = at
	r.wakeLocked()
}

func (r *assistantRun) Cancel() {
	r.cancelled.Store(true)
	if r.cancel != nil {
		r.cancel()
	}
}

func (r *assistantRun) setSteerer(fn func(context.Context, string) error) {
	r.mu.Lock()
	r.steerFn = fn
	r.mu.Unlock()
}

func (r *assistantRun) Steer(ctx context.Context, text string) error {
	r.mu.Lock()
	if r.done || r.cancelled.Load() {
		r.mu.Unlock()
		return &Fault{Status: 409, Code: "run_finished", Message: "当前对话回合已经结束"}
	}
	fn := r.steerFn
	r.mu.Unlock()
	if fn == nil {
		return &Fault{Status: 409, Code: "run_not_steerable", Message: "当前回合暂不支持实时引导"}
	}
	steerCtx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	if err := fn(steerCtx, text); err != nil {
		return &Fault{Status: 409, Code: "steer_rejected", Message: "无法实时接续当前回合", Cause: err}
	}
	r.mu.Lock()
	r.steerSeq++
	steerID := fmt.Sprintf("steer-%d", r.steerSeq)
	nowFn := r.now
	r.mu.Unlock()
	if nowFn == nil {
		nowFn = time.Now
	}
	_ = r.emit("steered", map[string]any{
		"id":   steerID,
		"text": text,
		"at":   nowFn().UnixMilli(),
	})
	return nil
}

func (r *assistantRun) wakeLocked() {
	for ch := range r.subs {
		select {
		case ch <- struct{}{}:
		default:
		}
	}
}

func (r *assistantRun) subscribe() (<-chan struct{}, func()) {
	ch := make(chan struct{}, 1)
	r.mu.Lock()
	r.subs[ch] = struct{}{}
	r.mu.Unlock()
	return ch, func() {
		r.mu.Lock()
		delete(r.subs, ch)
		r.mu.Unlock()
	}
}

func (r *assistantRun) readAfter(afterSeq int64) (batch []assistantRunEvent, done bool) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if afterSeq < 0 {
		afterSeq = 0
	}
	if int(afterSeq) < len(r.events) {
		slice := r.events[afterSeq:]
		batch = make([]assistantRunEvent, len(slice))
		copy(batch, slice)
	}
	return batch, r.done
}

type assistantRunManager struct {
	bgCtx    context.Context
	bgCancel context.CancelFunc
	now      func() time.Time
	logger   *slog.Logger
	slots    chan struct{}

	mu    sync.Mutex
	runs  map[string]*assistantRun
	order []string
}

func newAssistantRunManager(now func() time.Time, logger *slog.Logger) *assistantRunManager {
	if now == nil {
		now = time.Now
	}
	ctx, cancel := context.WithCancel(context.Background())
	return &assistantRunManager{
		bgCtx:    ctx,
		bgCancel: cancel,
		now:      now,
		logger:   logger,
		slots:    make(chan struct{}, assistantMaxConcurrentRuns),
		runs:     map[string]*assistantRun{},
	}
}

func (m *assistantRunManager) Close() {
	if m != nil && m.bgCancel != nil {
		m.bgCancel()
	}
}

func (m *assistantRunManager) Start(
	principal Principal,
	hasPrincipal bool,
	deviceID string,
	question string,
	runner func(ctx context.Context, emit func(string, any) error) error,
) (*assistantRun, error) {
	select {
	case m.slots <- struct{}{}:
	default:
		return nil, &Fault{Status: 429, Code: "assistant_busy", Message: "波西米亚正在处理其他对话，请稍后再试"}
	}

	rawID := make([]byte, 12)
	_, _ = rand.Read(rawID)
	runID := "run_" + hex.EncodeToString(rawID)
	startedAt := m.now().UnixMilli()

	base := m.bgCtx
	if hasPrincipal {
		base = WithPrincipal(base, principal)
	}
	runCtx, cancel := context.WithTimeout(base, assistantRunTimeout)
	run := &assistantRun{
		id:        runID,
		deviceID:  deviceID,
		question:  question,
		startedAt: startedAt,
		cancel:    cancel,
		now:       m.now,
		logger:    m.logger,
		subs:      map[chan struct{}]struct{}{},
	}
	runCtx = context.WithValue(runCtx, assistantRunCtxKey{}, run)
	_ = run.emit("run", map[string]any{
		"runId":    runID,
		"deviceId": deviceID,
		"question": question,
		"at":       startedAt,
	})

	m.mu.Lock()
	m.pruneLocked(m.now())
	m.runs[runID] = run
	m.order = append(m.order, runID)
	m.mu.Unlock()

	go func() {
		finished := false
		defer func() {
			if rec := recover(); rec != nil {
				if m.logger != nil {
					m.logger.Error("Detached assistant run panicked", "runId", runID, "panic", rec)
				}
				if !finished {
					run.finish(fmt.Errorf("波西米亚执行时发生内部异常，请重试"), m.now())
					finished = true
				}
			}
			cancel()
			<-m.slots
			time.AfterFunc(assistantRunRetain+time.Second, func() {
				m.mu.Lock()
				m.pruneLocked(m.now())
				m.mu.Unlock()
			})
		}()
		err := runner(runCtx, run.emit)
		run.finish(err, m.now())
		finished = true
	}()

	return run, nil
}

func (m *assistantRunManager) Get(id string) *assistantRun {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.runs[id]
}

// Active returns the most recently started run that is still executing, allowing another browser tab to attach.
func (m *assistantRunManager) Active() *assistantRun {
	m.mu.Lock()
	defer m.mu.Unlock()
	for i := len(m.order) - 1; i >= 0; i-- {
		run := m.runs[m.order[i]]
		if run == nil {
			continue
		}
		run.mu.Lock()
		done := run.done
		run.mu.Unlock()
		if !done {
			return run
		}
	}
	return nil
}

func (m *assistantRunManager) pruneLocked(now time.Time) {
	kept := m.order[:0]
	for _, id := range m.order {
		run := m.runs[id]
		if run == nil {
			continue
		}
		run.mu.Lock()
		expired := run.done && !run.finishedAt.IsZero() && now.Sub(run.finishedAt) >= assistantRunRetain
		run.mu.Unlock()
		if expired {
			delete(m.runs, id)
			continue
		}
		kept = append(kept, id)
	}
	m.order = kept
	for len(m.order) > assistantRunMaxStored {
		evicted := false
		for i, id := range m.order {
			run := m.runs[id]
			run.mu.Lock()
			done := run.done
			run.mu.Unlock()
			if done {
				delete(m.runs, id)
				m.order = append(m.order[:i], m.order[i+1:]...)
				evicted = true
				break
			}
		}
		if !evicted {
			break
		}
	}
}
