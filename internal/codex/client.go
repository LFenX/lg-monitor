// Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor

package codex

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"slices"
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

const (
	warmSessionIdleTTL = 10 * time.Minute
	warmPoolMaxEntries = 2
)

// NativeRuntime talks to the local Codex CLI via `codex app-server --stdio`.
// It keeps a small idle warm-session pool so consecutive Bohemia turns skip process cold-start.
type NativeRuntime struct {
	discover func(binaryPath, codexHome string) (ResolvedInvocation, bool)
	spawner  func(ctx context.Context, inv ResolvedInvocation, args []string, cfg LaunchConfig) (codexProcess, error)
	now      func() time.Time

	poolMu sync.Mutex
	warm   map[string]*warmSession
	closed bool
}

func NewNativeRuntime() *NativeRuntime { return &NativeRuntime{} }

func (r *NativeRuntime) nowTime() time.Time {
	if r != nil && r.now != nil {
		return r.now()
	}
	return time.Now()
}

// ResetPool closes all currently idle warm Codex sessions (e.g. after settings change) without disabling future turns.
func (r *NativeRuntime) ResetPool() {
	if r == nil {
		return
	}
	r.poolMu.Lock()
	old := r.warm
	r.warm = nil
	for _, s := range old {
		if s.idleTimer != nil {
			s.idleTimer.Stop()
			s.idleTimer = nil
		}
	}
	r.poolMu.Unlock()
	for _, s := range old {
		s.close()
	}
}

// Close shuts down all pooled warm Codex child processes cleanly on application exit.
func (r *NativeRuntime) Close() {
	if r == nil {
		return
	}
	r.poolMu.Lock()
	r.closed = true
	old := r.warm
	r.warm = nil
	for _, s := range old {
		if s.idleTimer != nil {
			s.idleTimer.Stop()
			s.idleTimer = nil
		}
	}
	r.poolMu.Unlock()
	for _, s := range old {
		s.close()
	}
}

type codeModeHostError struct {
	detail string
}

func (e *codeModeHostError) Error() string {
	return e.detail
}

// IsCodeModeHostMissing reports whether a Codex error or tool output indicates a missing
// codex-code-mode-host executable (for example after Codex updates and prunes an older bin/<hash> folder).
func IsCodeModeHostMissing(text string) bool {
	low := strings.ToLower(text)
	if !strings.Contains(low, "code-mode host") && !strings.Contains(low, "codex-code-mode-host") {
		return false
	}
	return strings.Contains(low, "failed to spawn") ||
		strings.Contains(low, "host executable was not found") ||
		strings.Contains(low, "executable was not found") ||
		strings.Contains(low, "no such file") ||
		strings.Contains(low, "cannot find the file") ||
		strings.Contains(low, "os error 2")
}

type turnSink struct {
	ctx                context.Context
	conn               *rpcConn
	cb                 Callbacks
	allowCodeModeAbort bool
	turnDone           chan error
	stateMu            sync.Mutex
	activeThreadID     string
	activeTurnID       string
	itemPhases         map[string]string
	itemStreamedText   map[string]bool
	cmdCommands        map[string]string
	cmdCwds            map[string]string
	cmdActions         map[string]string
	reqCancels         map[string]context.CancelFunc
	lastErrorMsg       string
	hasFinalAnswer     bool
	codeModeHostErr    string
	wg                 sync.WaitGroup
}

func newTurnSink(ctx context.Context, conn *rpcConn, cb Callbacks, allowCodeModeAbort bool) *turnSink {
	return &turnSink{
		ctx:                ctx,
		conn:               conn,
		cb:                 cb,
		allowCodeModeAbort: allowCodeModeAbort,
		turnDone:           make(chan error, 1),
		itemPhases:         map[string]string{},
		itemStreamedText:   map[string]bool{},
		cmdCommands:        map[string]string{},
		cmdCwds:            map[string]string{},
		cmdActions:         map[string]string{},
		reqCancels:         map[string]context.CancelFunc{},
	}
}

func canonicalRequestKey(id json.RawMessage) string {
	return strings.TrimSpace(string(id))
}

func (s *turnSink) noteCodeModeHostErr(detail string) {
	compact := compactErr(detail)
	if compact == "" {
		compact = "failed to spawn code-mode host: host executable was not found"
	}
	s.stateMu.Lock()
	if s.codeModeHostErr == "" {
		s.codeModeHostErr = compact
	}
	abortNow := s.allowCodeModeAbort && !s.hasFinalAnswer
	tid, turnID := s.activeThreadID, s.activeTurnID
	s.stateMu.Unlock()
	if abortNow {
		if tid != "" && turnID != "" {
			go func() {
				_ = s.conn.notify("turn/interrupt", map[string]any{"threadId": tid, "turnId": turnID})
			}()
		}
		s.finish(&codeModeHostError{detail: compact})
	}
}

func (s *turnSink) finish(err error) {
	select {
	case s.turnDone <- err:
	default:
	}
}

func (s *turnSink) onEOF(scanErr error) {
	if scanErr != nil && !errors.Is(scanErr, io.EOF) {
		s.finish(fmt.Errorf("读取 Codex 输出失败：%w", scanErr))
		return
	}
	s.stateMu.Lock()
	msg := s.lastErrorMsg
	s.stateMu.Unlock()
	if msg != "" {
		s.finish(errors.New(msg))
		return
	}
	if detail := s.conn.stderrText(); detail != "" {
		s.finish(fmt.Errorf("Codex 意外退出：%s", compactErr(detail)))
		return
	}
	s.finish(fmt.Errorf("Codex 进程提前结束"))
}

func (s *turnSink) handleMessage(msg rpcMessage) {
	// Server-initiated request (has both method and id): handle in goroutine so stdout never blocks.
	if msg.Method != "" && len(msg.ID) > 0 {
		reqID := append(json.RawMessage(nil), msg.ID...)
		reqKey := canonicalRequestKey(reqID)
		method := msg.Method
		params := append(json.RawMessage(nil), msg.Params...)
		reqCtx, reqCancel := context.WithCancel(s.ctx)
		s.stateMu.Lock()
		if prev := s.reqCancels[reqKey]; prev != nil {
			prev()
		}
		s.reqCancels[reqKey] = reqCancel
		s.stateMu.Unlock()
		s.wg.Add(1)
		go func() {
			defer s.wg.Done()
			defer func() {
				reqCancel()
				s.stateMu.Lock()
				delete(s.reqCancels, reqKey)
				s.stateMu.Unlock()
			}()
			handleServerRequest(reqCtx, s.conn, reqID, method, params, s.cb)
		}()
		return
	}
	if msg.Method == "" {
		return
	}
	switch msg.Method {
	case "item/started":
		handleItemLifecycle(msg.Params, true, &s.stateMu, s.itemPhases, s.itemStreamedText, s.cmdCommands, s.cmdCwds, s.cmdActions, s.cb, s.noteCodeModeHostErr)
	case "item/completed":
		handleItemLifecycle(msg.Params, false, &s.stateMu, s.itemPhases, s.itemStreamedText, s.cmdCommands, s.cmdCwds, s.cmdActions, s.cb, s.noteCodeModeHostErr)
	case "rawResponseItem/completed":
		var p struct {
			Item struct {
				Type   string          `json:"type"`
				Output json.RawMessage `json:"output"`
			} `json:"item"`
		}
		if json.Unmarshal(msg.Params, &p) == nil && (p.Item.Type == "custom_tool_call_output" || p.Item.Type == "function_call_output") {
			if outText := extractJSONOutputText(p.Item.Output); IsCodeModeHostMissing(outText) {
				s.noteCodeModeHostErr(outText)
			}
		}
	case "item/agentMessage/delta":
		var p struct {
			ItemID string `json:"itemId"`
			Delta  string `json:"delta"`
		}
		if json.Unmarshal(msg.Params, &p) == nil && p.Delta != "" {
			s.stateMu.Lock()
			phase := s.itemPhases[p.ItemID]
			s.itemStreamedText[p.ItemID] = true
			if phase != "commentary" {
				s.hasFinalAnswer = true
			}
			s.stateMu.Unlock()
			if phase == "commentary" {
				if s.cb.OnCommentary != nil {
					_ = s.cb.OnCommentary(p.ItemID, p.Delta, "", "running")
				}
			} else if s.cb.OnTextDelta != nil {
				_ = s.cb.OnTextDelta(p.ItemID, p.Delta)
			}
		}
	case "item/reasoning/summaryPartAdded":
		var p struct {
			ItemID       string `json:"itemId"`
			SummaryIndex int    `json:"summaryIndex"`
		}
		if json.Unmarshal(msg.Params, &p) == nil && p.SummaryIndex > 0 && s.cb.OnReasoning != nil {
			_ = s.cb.OnReasoning(p.ItemID, "\n\n", "", "running")
		}
	case "item/reasoning/summaryTextDelta", "item/reasoning/textDelta":
		var p struct {
			ItemID string `json:"itemId"`
			Delta  string `json:"delta"`
		}
		if json.Unmarshal(msg.Params, &p) == nil && p.Delta != "" && s.cb.OnReasoning != nil {
			_ = s.cb.OnReasoning(p.ItemID, p.Delta, "", "running")
		}
	case "item/commandExecution/outputDelta":
		var p struct {
			ItemID string `json:"itemId"`
			Delta  string `json:"delta"`
		}
		if json.Unmarshal(msg.Params, &p) == nil && p.Delta != "" && s.cb.OnCommand != nil {
			s.stateMu.Lock()
			cmd := s.cmdCommands[p.ItemID]
			cwd := s.cmdCwds[p.ItemID]
			kind := s.cmdActions[p.ItemID]
			s.stateMu.Unlock()
			_ = s.cb.OnCommand(CommandEvent{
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
		if json.Unmarshal(msg.Params, &p) == nil && s.cb.OnPlan != nil {
			_ = s.cb.OnPlan(PlanEvent{Explanation: p.Explanation, Steps: p.Plan})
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
		if json.Unmarshal(msg.Params, &p) == nil && s.cb.OnTokenUsage != nil {
			t := p.TokenUsage.Total
			_ = s.cb.OnTokenUsage(TokenUsage{
				InputTokens:       t.InputTokens,
				CachedInputTokens: t.CachedInputTokens,
				OutputTokens:      t.OutputTokens,
				ReasoningTokens:   t.ReasoningOutputTokens,
				TotalTokens:       t.TotalTokens,
				ContextWindow:     p.TokenUsage.ModelContextWindow,
			})
		}
	case "serverRequest/resolved":
		var p struct {
			RequestID json.RawMessage `json:"requestId"`
		}
		if json.Unmarshal(msg.Params, &p) == nil && len(p.RequestID) > 0 {
			reqKey := canonicalRequestKey(p.RequestID)
			s.stateMu.Lock()
			cancelFn := s.reqCancels[reqKey]
			delete(s.reqCancels, reqKey)
			s.stateMu.Unlock()
			if cancelFn != nil {
				cancelFn()
			}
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
				s.stateMu.Lock()
				s.lastErrorMsg = msgText
				s.stateMu.Unlock()
				if IsCodeModeHostMissing(msgText) {
					s.noteCodeModeHostErr(msgText)
				}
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
		s.stateMu.Lock()
		hostErrMsg := s.codeModeHostErr
		hasAnswer := s.hasFinalAnswer
		lastErr := s.lastErrorMsg
		s.stateMu.Unlock()
		if hostErrMsg != "" && !hasAnswer {
			s.finish(&codeModeHostError{detail: hostErrMsg})
			return
		}
		if p.Turn.Status == "interrupted" || p.Turn.Status == "cancelled" {
			s.finish(context.Canceled)
		} else if p.Turn.Status == "failed" {
			errText := ""
			if p.Turn.Error != nil {
				errText = p.Turn.Error.Message
			}
			if errText == "" {
				errText = lastErr
			}
			if errText == "" {
				errText = "Codex 本轮执行失败"
			}
			if IsCodeModeHostMissing(errText) {
				s.finish(&codeModeHostError{detail: compactErr(errText)})
				return
			}
			s.finish(errors.New(errText))
		} else {
			s.finish(nil)
		}
	}
}

type warmSession struct {
	key             string
	inv             ResolvedInvocation
	hadCodeModeHost bool
	customDiscover  bool
	conn            *rpcConn
	version         string
	lastUsed        time.Time
	idleTimer       *time.Timer
	dead            atomic.Bool

	sinkMu sync.RWMutex
	sink   *turnSink
}

func (s *warmSession) isAlive() bool {
	return s != nil && !s.dead.Load()
}

// isBinaryHealthy verifies the underlying executable and its companion code-mode host still exist on disk
// so a warm app-server spawned before a Codex auto-update is never reused after its bin/<hash> folder is pruned.
func (s *warmSession) isBinaryHealthy() bool {
	if !s.isAlive() {
		return false
	}
	if s.customDiscover {
		return true
	}
	if !isRegularFile(s.inv.Executable) {
		return false
	}
	if s.hadCodeModeHost || IsManagedVersionedPath(s.inv.Executable) {
		return HasCodeModeHost(s.inv)
	}
	return true
}

func (s *warmSession) setSink(sink *turnSink) {
	s.sinkMu.Lock()
	s.sink = sink
	s.sinkMu.Unlock()
}

func (s *warmSession) currentSink() *turnSink {
	s.sinkMu.RLock()
	sink := s.sink
	s.sinkMu.RUnlock()
	return sink
}

func (s *warmSession) close() {
	if s == nil {
		return
	}
	s.dead.Store(true)
	s.conn.close()
}

func (s *warmSession) startReader(onDead func(*warmSession)) {
	go func() {
		defer func() {
			s.dead.Store(true)
			s.conn.failPending()
			if onDead != nil {
				onDead(s)
			}
		}()
		sc := bufio.NewScanner(s.conn.proc.Stdout())
		sc.Buffer(make([]byte, 0, 64*1024), 8*1024*1024)
		for sc.Scan() {
			var msg rpcMessage
			if err := json.Unmarshal(sc.Bytes(), &msg); err != nil {
				continue
			}
			if s.conn.dispatch(msg) {
				continue
			}
			if sink := s.currentSink(); sink != nil {
				sink.handleMessage(msg)
			}
		}
		if sink := s.currentSink(); sink != nil {
			sink.onEOF(sc.Err())
		}
	}()
}

func warmSessionKey(inv ResolvedInvocation, cfg LaunchConfig) string {
	return inv.Executable + "|" + inv.Display + "|" + strings.Join(inv.PrefixArgs, ",") + "|" +
		strings.TrimSpace(cfg.CodexHome) + "|" + strings.TrimSpace(cfg.WorkDir) + "|" + strings.TrimSpace(cfg.Proxy)
}

func (r *NativeRuntime) acquireSession(ctx context.Context, cfg LaunchConfig, allowReuse bool) (*warmSession, bool, error) {
	if err := ctx.Err(); err != nil {
		return nil, false, err
	}
	inv, ok := r.resolve(cfg.BinaryPath, cfg.CodexHome)
	if !ok {
		return nil, false, fmt.Errorf("未在本机检测到 Codex CLI；请先安装并登录 Codex，或把接入提示词粘贴给本机 Codex 自动配置")
	}
	key := warmSessionKey(inv, cfg)

	if allowReuse {
		var candidate *warmSession
		r.poolMu.Lock()
		if s, exists := r.warm[key]; exists {
			if s.idleTimer != nil {
				s.idleTimer.Stop()
				s.idleTimer = nil
			}
			delete(r.warm, key)
			candidate = s
		}
		r.poolMu.Unlock()
		if candidate != nil {
			if candidate.isBinaryHealthy() && r.nowTime().Sub(candidate.lastUsed) < warmSessionIdleTTL {
				return candidate, true, nil
			}
			candidate.close()
		}
	}

	// Spawn decoupled from the single turn's context so the warm app-server can outlive one turn cleanly.
	conn, err := r.startAppServerResolved(context.Background(), inv, cfg)
	if err != nil {
		return nil, false, err
	}
	sess := &warmSession{
		key:             key,
		inv:             inv,
		hadCodeModeHost: HasCodeModeHost(inv),
		customDiscover:  r != nil && r.discover != nil,
		conn:            conn,
		lastUsed:        r.nowTime(),
	}
	sess.startReader(r.evictDeadSession)

	initCtx, initCancel := context.WithTimeout(ctx, 20*time.Second)
	defer initCancel()
	initRaw, err := conn.call(initCtx, "initialize", map[string]any{
		"clientInfo":   map[string]any{"name": "lgmon-bohemia", "version": "1.0.0"},
		"capabilities": map[string]any{"experimentalApi": true},
	})
	if err != nil {
		sess.close()
		return nil, false, fmt.Errorf("初始化本机 Codex 失败：%w", err)
	}
	var initRes struct {
		UserAgent string `json:"userAgent"`
	}
	if json.Unmarshal(initRaw, &initRes) == nil {
		sess.version = ParseVersion(initRes.UserAgent)
	}
	if err := conn.notify("initialized", nil); err != nil {
		sess.close()
		return nil, false, err
	}
	return sess, false, nil
}

func (r *NativeRuntime) releaseSession(sess *warmSession) {
	if sess == nil {
		return
	}
	sess.setSink(nil)
	if !sess.isAlive() {
		sess.close()
		return
	}
	now := r.nowTime()
	sess.lastUsed = now

	var evicted []*warmSession
	r.poolMu.Lock()
	if r.closed {
		r.poolMu.Unlock()
		sess.close()
		return
	}
	if r.warm == nil {
		r.warm = map[string]*warmSession{}
	}
	// Prune dead or expired entries first.
	for k, existing := range r.warm {
		if !existing.isAlive() || now.Sub(existing.lastUsed) >= warmSessionIdleTTL {
			if existing.idleTimer != nil {
				existing.idleTimer.Stop()
				existing.idleTimer = nil
			}
			evicted = append(evicted, existing)
			delete(r.warm, k)
		}
	}
	if old, exists := r.warm[sess.key]; exists {
		if old.idleTimer != nil {
			old.idleTimer.Stop()
			old.idleTimer = nil
		}
		evicted = append(evicted, old)
	}
	sess.idleTimer = time.AfterFunc(warmSessionIdleTTL, func() {
		r.evictIdleSession(sess.key, sess)
	})
	r.warm[sess.key] = sess
	for len(r.warm) > warmPoolMaxEntries {
		var oldestKey string
		var oldestTime time.Time
		for k, s := range r.warm {
			if k == sess.key {
				continue
			}
			if oldestKey == "" || s.lastUsed.Before(oldestTime) {
				oldestKey = k
				oldestTime = s.lastUsed
			}
		}
		if oldestKey == "" {
			break
		}
		evict := r.warm[oldestKey]
		if evict.idleTimer != nil {
			evict.idleTimer.Stop()
			evict.idleTimer = nil
		}
		evicted = append(evicted, evict)
		delete(r.warm, oldestKey)
	}
	r.poolMu.Unlock()
	for _, s := range evicted {
		s.close()
	}
}

func (r *NativeRuntime) evictIdleSession(key string, target *warmSession) {
	if r == nil || target == nil {
		return
	}
	var toClose *warmSession
	r.poolMu.Lock()
	if cur, ok := r.warm[key]; ok && cur == target {
		cur.idleTimer = nil
		delete(r.warm, key)
		toClose = cur
	}
	r.poolMu.Unlock()
	if toClose != nil {
		toClose.close()
	}
}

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
	closed   bool
	stderr   strings.Builder
	stderrMu sync.Mutex
}

func (r *NativeRuntime) evictDeadSession(target *warmSession) {
	if target == nil {
		return
	}
	var closeIt bool
	r.poolMu.Lock()
	if cur, exists := r.warm[target.key]; exists && cur == target {
		if cur.idleTimer != nil {
			cur.idleTimer.Stop()
			cur.idleTimer = nil
		}
		delete(r.warm, target.key)
		closeIt = true
	}
	r.poolMu.Unlock()
	if closeIt {
		target.close()
	}
}

func (r *NativeRuntime) startAppServer(ctx context.Context, cfg LaunchConfig) (*rpcConn, ResolvedInvocation, error) {
	inv, ok := r.resolve(cfg.BinaryPath, cfg.CodexHome)
	if !ok {
		return nil, ResolvedInvocation{}, fmt.Errorf("未在本机检测到 Codex CLI；请先安装并登录 Codex，或把接入提示词粘贴给本机 Codex 自动配置")
	}
	conn, err := r.startAppServerResolved(ctx, inv, cfg)
	return conn, inv, err
}

func (r *NativeRuntime) startAppServerResolved(ctx context.Context, inv ResolvedInvocation, cfg LaunchConfig) (*rpcConn, error) {
	// Disable third-party user hooks (such as wakatime) so non-interactive app-server turns never stall waiting on hooks.
	args := []string{"app-server", "--stdio", "--disable", "hooks"}
	proc, err := r.spawn(ctx, inv, args, cfg)
	if err != nil {
		return nil, err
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
	return conn, nil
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
	if c.closed {
		c.pendingM.Unlock()
		if detail := c.stderrText(); detail != "" {
			return nil, fmt.Errorf("Codex 进程提前退出：%s", compactErr(detail))
		}
		return nil, fmt.Errorf("Codex 进程意外中断")
	}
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
	c.closed = true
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

func truncateRunes(s string, maxRunes int) string {
	runes := []rune(s)
	if len(runes) <= maxRunes {
		return s
	}
	return string(runes[:maxRunes]) + "…"
}

func compactErr(text string) string {
	lines := strings.Split(strings.ReplaceAll(text, "\r\n", "\n"), "\n")
	for i := len(lines) - 1; i >= 0; i-- {
		line := strings.TrimSpace(lines[i])
		if line != "" && !strings.Contains(line, "rmcp::transport::worker") {
			return truncateRunes(line, 220)
		}
	}
	return truncateRunes(text, 220)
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

	conn, err := r.startAppServerResolved(probeCtx, inv, LaunchConfig{
		BinaryPath: inv.Display,
		CodexHome:  result.CodexHome,
		WorkDir:    cfg.WorkDir,
		Proxy:      cfg.Proxy,
	})
	if err != nil {
		result.Problem = err.Error()
		return result, nil
	}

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
	defer func() {
		conn.close()
		<-readDone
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

// RunTurn runs one full streaming Bohemia turn against local `codex app-server --stdio`,
// reusing a warm app-server process when available, falling back cleanly to a fresh spawn if stale,
// and self-healing automatically if a resumed thread or stale installation hits a missing code-mode host.
func (r *NativeRuntime) RunTurn(ctx context.Context, req TurnRequest, cb Callbacks) error {
	sess, reused, err := r.acquireSession(ctx, req.Launch, true)
	if err != nil {
		return err
	}
	started, cleanInterrupt, runErr := r.runTurnOnSession(ctx, sess, req, cb, true)
	if runErr != nil && reused && !started && ctx.Err() == nil {
		// Pooled process died before turn/start succeeded: transparently retry once on a fresh process.
		sess.close()
		fresh, _, ferr := r.acquireSession(ctx, req.Launch, false)
		if ferr != nil {
			return ferr
		}
		sess = fresh
		_, cleanInterrupt, runErr = r.runTurnOnSession(ctx, sess, req, cb, true)
	}
	var hostErr *codeModeHostError
	if runErr != nil && errors.As(runErr, &hostErr) && ctx.Err() == nil {
		// Stale code-mode host executable (typically after Codex updated and removed an older bin/<hash> folder
		// or a historical thread cached a deleted host path): reset warm pool, rediscover Codex fresh, and retry
		// once on a clean thread carrying prior conversation context.
		sess.close()
		r.ResetPool()
		if cb.OnRecovery != nil {
			_ = cb.OnRecovery("检测到旧版 Codex 执行环境已失效，正在自动重新定位 Codex 并重建健康会话…")
		}
		retryReq := req
		retryReq.ThreadID = ""
		if retryReq.FallbackPrompt != "" {
			retryReq.Prompt = retryReq.FallbackPrompt
		}
		if retryReq.Launch.BinaryPath != "" {
			if IsManagedVersionedPath(retryReq.Launch.BinaryPath) || !isRegularFile(retryReq.Launch.BinaryPath) {
				retryReq.Launch.BinaryPath = ""
			} else if inv, ok := r.resolve(retryReq.Launch.BinaryPath, retryReq.Launch.CodexHome); !ok || !HasCodeModeHost(inv) {
				retryReq.Launch.BinaryPath = ""
			}
		}
		fresh, _, ferr := r.acquireSession(ctx, retryReq.Launch, false)
		if ferr != nil {
			return ferr
		}
		sess = fresh
		_, cleanInterrupt, runErr = r.runTurnOnSession(ctx, sess, retryReq, cb, false)
		if runErr != nil && errors.As(runErr, &hostErr) {
			sess.close()
			return fmt.Errorf("本机 Codex 缺少执行组件 codex-code-mode-host（%s），请更新或重新安装 Codex 后重试", hostErr.detail)
		}
	}
	if (runErr == nil || (errors.Is(runErr, context.Canceled) && cleanInterrupt)) && sess.isBinaryHealthy() {
		r.releaseSession(sess)
	} else {
		sess.close()
	}
	return runErr
}

func (r *NativeRuntime) runTurnOnSession(ctx context.Context, sess *warmSession, req TurnRequest, cb Callbacks, allowCodeModeAbort bool) (turnStarted bool, cleanInterrupt bool, err error) {
	conn := sess.conn
	turnCtx, turnCancel := context.WithCancel(ctx)
	defer turnCancel()
	sink := newTurnSink(turnCtx, conn, cb, allowCodeModeAbort)
	sess.setSink(sink)
	defer sess.setSink(nil)

	initCtx, initCancel := context.WithTimeout(ctx, 20*time.Second)
	defer initCancel()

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
		} else if !sess.isAlive() {
			return false, false, rerr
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
			return false, false, fmt.Errorf("创建 Codex 对话线程失败：%w", err)
		}
		var res struct {
			Thread struct {
				ID string `json:"id"`
			} `json:"thread"`
			Model string `json:"model"`
		}
		if err := json.Unmarshal(resRaw, &res); err != nil || res.Thread.ID == "" {
			return false, false, fmt.Errorf("Codex 未返回有效的线程 ID")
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
	sink.stateMu.Lock()
	sink.activeThreadID = threadID
	sink.stateMu.Unlock()

	if cb.OnThreadReady != nil {
		if err := cb.OnThreadReady(threadID, sess.version, resolvedModel); err != nil {
			return false, false, err
		}
	}

	turnParams := map[string]any{
		"threadId": threadID,
		"summary":  "detailed",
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
		return false, false, fmt.Errorf("启动 Codex 回答失败：%w", err)
	}
	turnStarted = true
	var turnRes struct {
		Turn struct {
			ID string `json:"id"`
		} `json:"turn"`
	}
	if json.Unmarshal(turnRaw, &turnRes) == nil && turnRes.Turn.ID != "" {
		sink.stateMu.Lock()
		sink.activeTurnID = turnRes.Turn.ID
		sink.stateMu.Unlock()
		if cb.OnTurnStarted != nil {
			cb.OnTurnStarted(func(steerCtx context.Context, text string) error {
				trimmed := strings.TrimSpace(text)
				if trimmed == "" {
					return fmt.Errorf("引导消息不能为空")
				}
				sink.stateMu.Lock()
				tid, curTurnID := sink.activeThreadID, sink.activeTurnID
				sink.stateMu.Unlock()
				if tid == "" || curTurnID == "" {
					return fmt.Errorf("当前回合尚未就绪")
				}
				resRaw, serr := conn.call(steerCtx, "turn/steer", map[string]any{
					"threadId":       tid,
					"expectedTurnId": curTurnID,
					"input": []map[string]any{
						{"type": "text", "text": trimmed},
					},
				})
				if serr != nil {
					return serr
				}
				var steerRes struct {
					TurnID string `json:"turnId"`
				}
				if json.Unmarshal(resRaw, &steerRes) == nil && steerRes.TurnID != "" {
					sink.stateMu.Lock()
					sink.activeTurnID = steerRes.TurnID
					sink.stateMu.Unlock()
				}
				return nil
			})
		}
	}

	select {
	case err := <-sink.turnDone:
		// Cancel turnCtx before waiting so any in-flight OnApproval goroutine exits immediately on Codex EOF.
		turnCancel()
		sink.wg.Wait()
		return turnStarted, false, err
	case <-ctx.Done():
		turnCancel()
		sink.stateMu.Lock()
		tid, turnID := sink.activeThreadID, sink.activeTurnID
		sink.stateMu.Unlock()
		if tid != "" && turnID != "" {
			intCtx, intCancel := context.WithTimeout(context.Background(), 450*time.Millisecond)
			go func() {
				defer intCancel()
				_, _ = conn.call(intCtx, "turn/interrupt", map[string]any{"threadId": tid, "turnId": turnID})
			}()
			timer := time.NewTimer(650 * time.Millisecond)
			select {
			case <-sink.turnDone:
				cleanInterrupt = true
			case <-timer.C:
			}
			timer.Stop()
		}
		if !cleanInterrupt {
			sess.close()
		}
		sink.wg.Wait()
		return turnStarted, cleanInterrupt, ctx.Err()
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
			ItemID    string   `json:"itemId"`
			Reason    string   `json:"reason"`
			GrantRoot string   `json:"grantRoot"`
			Files     []string `json:"files"`
			Changes   []struct {
				Path string `json:"path"`
			} `json:"changes"`
		}
		_ = json.Unmarshal(params, &p)
		files := append([]string(nil), p.Files...)
		for _, ch := range p.Changes {
			if ch.Path != "" {
				files = append(files, ch.Path)
			}
		}
		decision := "decline"
		if cb.OnApproval != nil {
			ans := cb.OnApproval(ctx, ApprovalRequest{
				Kind:    "file_change",
				CallID:  p.ItemID,
				Cwd:     p.GrantRoot,
				Reason:  p.Reason,
				Summary: "修改本机文件",
				Files:   files,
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
			CallID    string                     `json:"callId"`
			Reason    string                     `json:"reason"`
			GrantRoot string                     `json:"grantRoot"`
			FileChgs  map[string]json.RawMessage `json:"fileChanges"`
		}
		_ = json.Unmarshal(params, &p)
		var files []string
		for path := range p.FileChgs {
			if path != "" {
				files = append(files, path)
			}
		}
		slices.Sort(files)
		decision := "denied"
		if cb.OnApproval != nil {
			ans := cb.OnApproval(ctx, ApprovalRequest{
				Kind:    "file_change",
				CallID:  p.CallID,
				Cwd:     p.GrantRoot,
				Reason:  p.Reason,
				Summary: "修改本机文件",
				Files:   files,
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
	case "item/tool/requestUserInput":
		var p struct {
			ItemID     string `json:"itemId"`
			IsBlocking *bool  `json:"isBlocking"`
			Questions  []struct {
				ID       string            `json:"id"`
				Header   string            `json:"header"`
				Question string            `json:"question"`
				IsOther  bool              `json:"isOther"`
				IsSecret bool              `json:"isSecret"`
				Options  []UserInputOption `json:"options"`
			} `json:"questions"`
		}
		_ = json.Unmarshal(params, &p)
		questions := make([]UserInputQuestion, 0, len(p.Questions))
		for i, q := range p.Questions {
			qid := strings.TrimSpace(q.ID)
			if qid == "" {
				qid = fmt.Sprintf("q%d", i+1)
			}
			opts := make([]UserInputOption, 0, len(q.Options))
			for _, o := range q.Options {
				label := strings.TrimSpace(o.Label)
				if label == "" {
					continue
				}
				opts = append(opts, UserInputOption{
					Label:       label,
					Description: strings.TrimSpace(o.Description),
				})
			}
			isOther := q.IsOther || len(opts) == 0
			questions = append(questions, UserInputQuestion{
				ID:       qid,
				Header:   strings.TrimSpace(q.Header),
				Question: strings.TrimSpace(q.Question),
				IsOther:  isOther,
				IsSecret: q.IsSecret,
				Options:  opts,
			})
		}
		isBlocking := true
		if p.IsBlocking != nil {
			isBlocking = *p.IsBlocking
		}
		answersPayload := map[string]map[string][]string{}
		if cb.OnUserInput != nil && len(questions) > 0 {
			res := cb.OnUserInput(ctx, UserInputRequest{
				CallID:     p.ItemID,
				Questions:  questions,
				IsBlocking: isBlocking,
			})
			if !res.Cancelled {
				for qid, vals := range res.Answers {
					cleaned := make([]string, 0, len(vals))
					for _, v := range vals {
						if t := strings.TrimSpace(v); t != "" {
							cleaned = append(cleaned, t)
						}
					}
					if len(cleaned) > 0 {
						answersPayload[qid] = map[string][]string{"answers": cleaned}
					}
				}
			}
		}
		_ = conn.respond(id, map[string]any{"answers": answersPayload})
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
	onHostMissing func(string),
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
		text := strings.TrimSpace(strings.Join(item.Summary, "\n\n"))
		if text == "" {
			text = strings.TrimSpace(strings.Join(item.Content, "\n\n"))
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
		if json.Unmarshal(wrap.Item, &item) != nil {
			return
		}
		if !started && onHostMissing != nil && IsCodeModeHostMissing(item.AggregatedOutput) {
			onHostMissing(item.AggregatedOutput)
		}
		if cb.OnCommand == nil {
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
				Path     string          `json:"path"`
				MovePath string          `json:"movePath"`
				NewPath  string          `json:"newPath"`
				Kind     json.RawMessage `json:"kind"`
				Diff     string          `json:"diff"`
			} `json:"changes"`
		}
		if json.Unmarshal(wrap.Item, &item) != nil || cb.OnFileChange == nil {
			return
		}
		entries := make([]FileChangeEntry, 0, len(item.Changes))
		for _, ch := range item.Changes {
			kindStr := "update"
			movePath := ch.MovePath
			if movePath == "" {
				movePath = ch.NewPath
			}
			var plain string
			if json.Unmarshal(ch.Kind, &plain) == nil && plain != "" {
				kindStr = plain
			} else {
				var obj struct {
					Type     string `json:"type"`
					MovePath string `json:"movePath"`
					NewPath  string `json:"newPath"`
				}
				if json.Unmarshal(ch.Kind, &obj) == nil {
					if obj.Type != "" {
						kindStr = obj.Type
					}
					if movePath == "" {
						movePath = obj.MovePath
					}
					if movePath == "" {
						movePath = obj.NewPath
					}
				}
			}
			entries = append(entries, FileChangeEntry{Path: ch.Path, Kind: kindStr, MovePath: movePath, Diff: ch.Diff})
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
		if json.Unmarshal(wrap.Item, &item) != nil {
			return
		}
		output := ""
		if item.Error != nil && item.Error.Message != "" {
			output = item.Error.Message
		} else if len(item.Result) > 0 && string(item.Result) != "null" {
			output = string(item.Result)
		}
		if !started && onHostMissing != nil && IsCodeModeHostMissing(output) {
			onHostMissing(output)
		}
		if cb.OnMCPTool == nil {
			return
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
	case "functionCallOutput":
		if !started && onHostMissing != nil {
			var item struct {
				Output json.RawMessage `json:"output"`
			}
			if json.Unmarshal(wrap.Item, &item) == nil {
				if outText := extractJSONOutputText(item.Output); IsCodeModeHostMissing(outText) {
					onHostMissing(outText)
				}
			}
		}
	case "dynamicToolCall":
		if !started && onHostMissing != nil {
			var item struct {
				ContentItems json.RawMessage `json:"contentItems"`
			}
			if json.Unmarshal(wrap.Item, &item) == nil {
				if outText := extractJSONOutputText(item.ContentItems); IsCodeModeHostMissing(outText) {
					onHostMissing(outText)
				}
			}
		}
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

func extractJSONOutputText(raw json.RawMessage) string {
	trimmed := strings.TrimSpace(string(raw))
	if trimmed == "" || trimmed == "null" {
		return ""
	}
	var plain string
	if json.Unmarshal(raw, &plain) == nil {
		return plain
	}
	var items []struct {
		Text string `json:"text"`
	}
	if json.Unmarshal(raw, &items) == nil && len(items) > 0 {
		var parts []string
		for _, it := range items {
			if it.Text != "" {
				parts = append(parts, it.Text)
			}
		}
		if len(parts) > 0 {
			return strings.Join(parts, "\n")
		}
	}
	var obj struct {
		Output  string `json:"output"`
		Text    string `json:"text"`
		Message string `json:"message"`
	}
	if json.Unmarshal(raw, &obj) == nil {
		if obj.Output != "" {
			return obj.Output
		}
		if obj.Text != "" {
			return obj.Text
		}
		if obj.Message != "" {
			return obj.Message
		}
	}
	return trimmed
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
