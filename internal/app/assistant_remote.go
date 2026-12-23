// Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor

package app

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"sync"
	"time"

	"github.com/LFenX/lg-monitor/internal/api"
	"github.com/LFenX/lg-monitor/internal/cloud"
	"github.com/LFenX/lg-monitor/internal/codex"
	"github.com/LFenX/lg-monitor/internal/config"
	"github.com/LFenX/lg-monitor/internal/osinfo"
)

const (
	remoteAssistantPollIdleInterval = 8 * time.Second
	remoteAssistantPollActiveEvery  = 2500 * time.Millisecond
	remoteAssistantPollMaxBackoff   = 15 * time.Second
	remoteAssistantPollBurstEvery   = 1 * time.Second
	remoteAssistantBurstWindow      = 30 * time.Second
	remoteAssistantCallerFastPoll   = 200 * time.Millisecond
	remoteAssistantCallerIdlePoll   = 450 * time.Millisecond
	remoteAssistantPushFlushEvery   = 220 * time.Millisecond
	remoteAssistantPushKeepalive    = 5 * time.Second
	remoteAssistantMaxWorkers       = 2
)

// CloudAssistantCap implements cloud.AssistantCapProvider so other devices signed into the
// same cloud account can see whether this computer's local Codex CLI is ready to run Bohemia.
func (b *APIBackend) CloudAssistantCap(ctx context.Context) *cloud.AssistantCap {
	cfg := b.options.Config.Snapshot()
	settings := cfg.Settings.Assistant
	connected := settings.Connected || settings.CodexPath != "" || settings.CodexHome != ""
	if !connected {
		return &cloud.AssistantCap{Ready: false, RPC: true}
	}
	probe := b.probeCodexCached(ctx, settings, false)
	models := make([]string, 0, min(len(probe.Models), 12))
	for _, m := range probe.Models {
		if len(models) >= 12 {
			break
		}
		models = append(models, m.ID)
	}
	activeModel := firstOf(settings.EffectiveModel(), probe.DefaultModel)
	return &cloud.AssistantCap{
		Ready:   probe.Installed && probe.LoggedIn,
		Version: probe.Version,
		Model:   activeModel,
		Models:  models,
		Account: probe.Account,
		Sandbox: settings.EffectiveSandbox(),
		Effort:  settings.EffectiveReasoningEffort(),
		RPC:     true,
	}
}

// assistantTargets lists this computer first followed by every cloud-synced device in the same account.
func (b *APIBackend) assistantTargets(ctx context.Context, _ *config.Config, local api.AssistantStatus) []api.AssistantTarget {
	localName, localAvatar := b.CloudIdentity(ctx)
	if b.options.Cloud != nil {
		st := b.options.Cloud.Status(ctx)
		if strings.TrimSpace(st.DeviceName) != "" {
			localName = st.DeviceName
		}
	}
	if strings.TrimSpace(localName) == "" {
		localName = "本机"
	}
	targets := []api.AssistantTarget{
		{
			ID:              "",
			Name:            localName,
			Local:           true,
			OS:              osinfo.Label(),
			Avatar:          localAvatar,
			Online:          true,
			CodexReady:      local.Configured,
			CodexVersion:    local.Codex.Version,
			Model:           local.Model,
			Models:          local.Models,
			Account:         local.Codex.Account,
			Sandbox:         local.Codex.Sandbox,
			ReasoningEffort: local.Codex.ReasoningEffort,
			Problem:         local.Problem,
		},
	}
	if b.options.Cloud == nil || !b.options.Cloud.ActiveSession() {
		return targets
	}
	for _, dev := range b.options.Cloud.Devices() {
		if dev.IsCurrent {
			continue
		}
		t := api.AssistantTarget{
			ID:     dev.ID,
			Name:   firstOf(dev.Name, dev.ID),
			Local:  false,
			OS:     dev.OS,
			Avatar: dev.Avatar,
			Online: dev.Online,
		}
		if dev.Assistant != nil {
			t.CodexReady = dev.Online && dev.Assistant.Ready && dev.Assistant.RPC
			t.CodexVersion = dev.Assistant.Version
			t.Model = dev.Assistant.Model
			t.Models = dev.Assistant.Models
			t.Account = dev.Assistant.Account
			t.Sandbox = dev.Assistant.Sandbox
			t.ReasoningEffort = dev.Assistant.Effort
		}
		if !t.CodexReady {
			switch {
			case !dev.Online:
				t.Problem = "该设备当前离线"
			case dev.Assistant == nil || !dev.Assistant.RPC:
				t.Problem = "该设备的 lgmon 版本尚未支持远端波西米亚，升级后即可使用"
			default:
				t.Problem = "该设备尚未接入本机 Codex CLI"
			}
		}
		targets = append(targets, t)
	}
	return targets
}

// runRemoteAssistant relays a Bohemia turn to another online device signed into the same cloud account,
// streaming all coding-agent steps, widgets, and interactive confirmations back in real time.
func (b *APIBackend) runRemoteAssistant(
	ctx context.Context,
	targetDeviceID string,
	input api.AssistantInput,
	toolbox api.AssistantToolbox,
	emit func(string, any) error,
) error {
	if b.options.Cloud == nil || !b.options.Cloud.ActiveSession() {
		return &api.Fault{
			Status:  409,
			Code:    "cloud_not_logged_in",
			Message: "请先登录云同步账号，才能跨设备运行远端波西米亚。",
		}
	}

	// Clear DeviceID on the forwarded input so the target executes locally and never relays again.
	forwarded := input
	forwarded.DeviceID = ""

	created, err := b.options.Cloud.CreateRemoteAssistantJob(ctx, targetDeviceID, forwarded)
	if err != nil {
		return remoteAssistantFault(err)
	}

	_ = emit("meta", map[string]any{
		"remoteDeviceId":   targetDeviceID,
		"remoteDeviceName": created.TargetName,
		"jobId":            created.JobID,
	})

	bridge, _ := toolbox.(api.AssistantApprovalBridge)
	var cleanups []func()
	defer func() {
		for _, fn := range cleanups {
			fn()
		}
	}()

	var (
		cursor       int64
		lastErrMsg   string
		netFailures  int
		idlePolls    int
		fastInterval = remoteAssistantCallerFastPoll
		idleInterval = remoteAssistantCallerIdlePoll
	)
	if b.options.RemoteAssistantPollInterval > 0 {
		fastInterval = b.options.RemoteAssistantPollInterval
		idleInterval = b.options.RemoteAssistantPollInterval
	}

	for {
		page, err := b.options.Cloud.GetRemoteAssistantEvents(ctx, created.JobID, cursor)
		if err != nil {
			if ctx.Err() != nil {
				b.cancelRemoteJobAsync(created.JobID)
				return ctx.Err()
			}
			var re *cloud.RemoteError
			if errors.As(err, &re) && re.Status >= 400 && re.Status < 500 {
				return remoteAssistantFault(err)
			}
			netFailures++
			if netFailures >= 8 {
				return &api.Fault{Status: 502, Code: "remote_poll_failed", Message: "拉取远端波西米亚进度失败，请检查网络连接", Cause: err}
			}
			if !sleepCtx(ctx, idleInterval*2) {
				b.cancelRemoteJobAsync(created.JobID)
				return ctx.Err()
			}
			continue
		}
		netFailures = 0
		if len(page.Events) > 0 {
			idlePolls = 0
		} else {
			idlePolls++
		}

		for _, ev := range page.Events {
			if ev.Seq > cursor {
				cursor = ev.Seq
			}
			switch ev.Event {
			case "done":
				// Let outer return produce the single terminal done event.
				continue
			case "error":
				var errPayload struct {
					Message string `json:"message"`
				}
				if json.Unmarshal(ev.Data, &errPayload) == nil && errPayload.Message != "" {
					lastErrMsg = errPayload.Message
				}
				continue
			case "confirm":
				if bridge != nil {
					var cf struct {
						ID string `json:"id"`
					}
					if json.Unmarshal(ev.Data, &cf) == nil && cf.ID != "" {
						approvalID := cf.ID
						jobID := created.JobID
						cleanup := bridge.RegisterApproval(approvalID, func(res api.AssistantApprovalResult) {
							approveCtx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
							defer cancel()
							_ = b.options.Cloud.ApproveRemoteAssistantJob(approveCtx, jobID, approvalID, res.Approved, res.Scope)
						})
						cleanups = append(cleanups, cleanup)
					}
				}
				_ = emit("confirm", attachRemoteConfirm(ev.Data, targetDeviceID, created.TargetName))
			case "question":
				var qp struct {
					ID        string                    `json:"id"`
					Title     string                    `json:"title"`
					ExpiresAt int64                     `json:"expiresAt"`
					Questions []codex.UserInputQuestion `json:"questions"`
				}
				if json.Unmarshal(ev.Data, &qp) == nil && qp.ID != "" {
					b.notifyAssistantQuestion(b.options.Config.Snapshot(), strings.TrimSpace(input.Lang), qp.ID, qp.Title, qp.Questions, created.TargetName, qp.ExpiresAt)
				}
				_ = emit("question", attachRemoteConfirm(ev.Data, targetDeviceID, created.TargetName))
			case "widget":
				_ = emit("widget", attachWidgetDeviceID(ev.Data, targetDeviceID))
			case "navigate":
				_ = emit("navigate", rewriteRemoteNavigate(ev.Data, targetDeviceID))
			case "ui_action":
				_ = emit("ui_action", rewriteRemoteUIAction(ev.Data, targetDeviceID))
			case "change":
				_ = emit("change", rewriteRemoteChange(ev.Data, targetDeviceID))
			case "meta":
				_ = emit("meta", attachRemoteMeta(ev.Data, targetDeviceID, created.TargetName))
			default:
				_ = emit(ev.Event, json.RawMessage(ev.Data))
			}
		}

		if (page.Status == "done" || page.Status == "error" || page.Status == "cancelled") && cursor >= page.LastSeq {
			switch page.Status {
			case "done":
				return nil
			case "cancelled":
				return context.Canceled
			default:
				return &api.Fault{
					Status:  502,
					Code:    "remote_assistant_failed",
					Message: firstOf(lastErrMsg, page.Error, "远端设备执行波西米亚失败"),
				}
			}
		}

		waitFor := fastInterval
		if idlePolls >= 2 {
			waitFor = idleInterval
		}
		if !sleepCtx(ctx, waitFor) {
			b.cancelRemoteJobAsync(created.JobID)
			return ctx.Err()
		}
	}
}

func (b *APIBackend) cancelRemoteJobAsync(jobID string) {
	if b.options.Cloud == nil || jobID == "" {
		return
	}
	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		_ = b.options.Cloud.CancelRemoteAssistantJob(ctx, jobID)
	}()
}

// RunRemoteAssistantWorker polls for queued same-account remote Bohemia jobs addressed to this
// computer and executes them locally through Codex CLI, streaming events and approvals back via cloud sync.
func (b *APIBackend) RunRemoteAssistantWorker(ctx context.Context, toolboxFactory func() (api.AssistantToolbox, error)) {
	if b.options.Cloud == nil || toolboxFactory == nil {
		return
	}
	sem := make(chan struct{}, remoteAssistantMaxWorkers)
	var wg sync.WaitGroup
	defer wg.Wait()

	activeInterval := remoteAssistantPollActiveEvery
	maxBackoff := remoteAssistantPollMaxBackoff
	burstInterval := remoteAssistantPollBurstEvery
	idleInterval := remoteAssistantPollIdleInterval
	if b.options.RemoteAssistantPollInterval > 0 {
		activeInterval = b.options.RemoteAssistantPollInterval
		maxBackoff = b.options.RemoteAssistantPollInterval
		burstInterval = b.options.RemoteAssistantPollInterval
		idleInterval = b.options.RemoteAssistantPollInterval
	}

	var (
		burstMu    sync.Mutex
		burstUntil time.Time
		emptyPolls int
	)
	markBurst := func() {
		burstMu.Lock()
		burstUntil = b.options.Now().Add(remoteAssistantBurstWindow)
		burstMu.Unlock()
	}

	for {
		if ctx.Err() != nil {
			return
		}
		if !b.options.Cloud.ActiveSession() || !b.localCodexReadyForRemote() {
			emptyPolls = 0
			if !sleepCtx(ctx, idleInterval) {
				return
			}
			continue
		}

		jobs, err := b.options.Cloud.PollRemoteAssistantJobs(ctx)
		if err == nil && len(jobs) > 0 {
			emptyPolls = 0
		jobsLoop:
			for _, job := range jobs {
				select {
				case sem <- struct{}{}:
				default:
					break jobsLoop
				}
				markBurst()
				jobID := job.ID
				wg.Add(1)
				go func() {
					defer wg.Done()
					defer func() { <-sem }()
					defer markBurst()
					defer func() {
						if rec := recover(); rec != nil && b.options.Logger != nil {
							b.options.Logger.Error("Remote assistant job panicked", "jobId", jobID, "panic", rec)
						}
					}()
					b.executeRemoteAssistantJob(ctx, jobID, toolboxFactory)
				}()
			}
		} else {
			emptyPolls++
		}

		sleepFor := activeInterval
		if emptyPolls >= 4 {
			// Adaptive idle backoff cuts D1 polling volume 6x when no remote jobs arrive,
			// while snapping back to 1s immediately once any job is active.
			step := min(emptyPolls-3, 4)
			sleepFor = min(activeInterval*time.Duration(1<<step), maxBackoff)
		}
		burstMu.Lock()
		if b.options.Now().Before(burstUntil) {
			sleepFor = burstInterval
			emptyPolls = 0
		}
		burstMu.Unlock()
		if !sleepCtx(ctx, sleepFor) {
			return
		}
	}
}

func (b *APIBackend) localCodexReadyForRemote() bool {
	settings := b.options.Config.Snapshot().Settings.Assistant
	if !settings.Connected && settings.CodexPath == "" && settings.CodexHome == "" {
		return false
	}
	// If we have a cached probe result and it explicitly reports Codex is missing or logged out, skip polling D1.
	cfg := b.launchConfig(settings)
	cacheKey := cfg.BinaryPath + "|" + cfg.CodexHome + "|" + cfg.WorkDir + "|" + cfg.Proxy
	b.codexProbe.mu.Lock()
	knownUnready := b.codexProbe.key == cacheKey && !b.codexProbe.at.IsZero() && (!b.codexProbe.result.Installed || !b.codexProbe.result.LoggedIn)
	b.codexProbe.mu.Unlock()
	return !knownUnready
}

func (b *APIBackend) executeRemoteAssistantJob(
	parent context.Context,
	jobID string,
	toolboxFactory func() (api.AssistantToolbox, error),
) {
	claimed, err := b.options.Cloud.ClaimRemoteAssistantJob(parent, jobID)
	if err != nil {
		return
	}
	if claimed.CancelRequested {
		finCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		_, _ = b.options.Cloud.PushRemoteAssistantEvents(finCtx, jobID, nil, "cancelled", "")
		cancel()
		return
	}

	var input api.AssistantInput
	if err := json.Unmarshal(claimed.Input, &input); err != nil || len(input.Messages) == 0 {
		finCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		_, _ = b.options.Cloud.PushRemoteAssistantEvents(finCtx, jobID, nil, "error", "远端对话参数无效")
		cancel()
		return
	}
	// Always execute on this computer; never forward again.
	input.DeviceID = ""

	toolbox, err := toolboxFactory()
	if err != nil {
		finCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		_, _ = b.options.Cloud.PushRemoteAssistantEvents(finCtx, jobID, nil, "error", "无法初始化本机工具箱")
		cancel()
		return
	}
	bridge, _ := toolbox.(api.AssistantApprovalBridge)

	jobCtx, jobCancel := context.WithTimeout(
		api.WithPrincipal(parent, api.Principal{Name: "remote-bohemia", Scope: api.ScopeConfig, Local: true}),
		20*time.Minute,
	)
	defer jobCancel()

	var (
		mu        sync.Mutex
		nextSeq   int64
		pending   []cloud.RemoteAssistantEvent
		delivered = map[string]bool{}
		flushCh   = make(chan struct{}, 1)
		stopPush  = make(chan struct{})
		pushDone  = make(chan struct{})
	)

	const (
		maxEventsPerPush = 64
		maxPushBodyBytes = 256 * 1024
	)

	emit := func(event string, data any) error {
		encoded, merr := json.Marshal(data)
		if merr != nil {
			return merr
		}
		if len(encoded) > maxPushBodyBytes-4096 {
			// Cap oversized single-event payloads so the relay Worker never rejects them with HTTP 413.
			fallback, _ := json.Marshal(map[string]any{"truncated": true, "event": event})
			encoded = fallback
		}
		mu.Lock()
		nextSeq++
		pending = append(pending, cloud.RemoteAssistantEvent{
			Seq:   nextSeq,
			Event: event,
			Data:  encoded,
		})
		pendingLen := len(pending)
		mu.Unlock()
		// Flush immediately for control/milestone events or large queues; let streaming deltas coalesce on the ticker.
		isDelta := event == "text" || event == "reasoning" || event == "commentary" || event == "command"
		if !isDelta || pendingLen >= 32 {
			select {
			case flushCh <- struct{}{}:
			default:
			}
		}
		return nil
	}

	takeBatch := func() []cloud.RemoteAssistantEvent {
		mu.Lock()
		defer mu.Unlock()
		if len(pending) == 0 {
			return nil
		}
		n := min(len(pending), 96)
		raw := make([]cloud.RemoteAssistantEvent, n)
		copy(raw, pending[:n])
		clear(pending[:n])
		pending = pending[n:]
		coalesced := coalesceRemoteEvents(raw)
		// Respect the relay Worker's 64-event and 320 KiB body caps so pushes never enter an infinite retry loop.
		out := make([]cloud.RemoteAssistantEvent, 0, min(len(coalesced), maxEventsPerPush))
		bodyBytes := 128
		overflowStart := len(coalesced)
		for i, ev := range coalesced {
			evBytes := len(ev.Data) + len(ev.Event) + 64
			if len(out) >= maxEventsPerPush || (len(out) > 0 && bodyBytes+evBytes > maxPushBodyBytes) {
				overflowStart = i
				break
			}
			out = append(out, ev)
			bodyBytes += evBytes
		}
		if overflowStart < len(coalesced) {
			pending = append(coalesced[overflowStart:], pending...)
		}
		return out
	}

	requeueFront := func(batch []cloud.RemoteAssistantEvent) {
		if len(batch) == 0 {
			return
		}
		mu.Lock()
		pending = append(batch, pending...)
		mu.Unlock()
	}

	processPushResult := func(res cloud.RemoteAssistantPushResult) {
		if res.CancelRequested {
			jobCancel()
		}
		if bridge != nil {
			for _, a := range res.Approvals {
				if delivered[a.ApprovalID] {
					continue
				}
				if bridge.ResolveApproval(a.ApprovalID, api.AssistantApprovalResult{Approved: a.Approved, Scope: a.Scope}) {
					delivered[a.ApprovalID] = true
				}
			}
		}
	}

	flushInterval := remoteAssistantPushFlushEvery
	keepaliveInterval := remoteAssistantPushKeepalive
	if b.options.RemoteAssistantPollInterval > 0 {
		flushInterval = b.options.RemoteAssistantPollInterval
		keepaliveInterval = b.options.RemoteAssistantPollInterval
	}

	go func() {
		defer close(pushDone)
		flushTicker := time.NewTicker(flushInterval)
		keepaliveTicker := time.NewTicker(keepaliveInterval)
		defer flushTicker.Stop()
		defer keepaliveTicker.Stop()

		pushBatch := func(forceHeartbeat bool) {
			batch := takeBatch()
			if len(batch) == 0 && !forceHeartbeat {
				return
			}
			res, perr := b.options.Cloud.PushRemoteAssistantEvents(jobCtx, jobID, batch, "", "")
			if perr != nil {
				var re *cloud.RemoteError
				if errors.As(perr, &re) && re.Status >= 400 && re.Status < 500 && re.Status != 429 {
					// Permanent client rejection (e.g. 400/404/409/413): do not infinitely requeue the same payload.
					if re.Status == 404 || re.Status == 409 {
						jobCancel()
					}
					return
				}
				requeueFront(batch)
				return
			}
			processPushResult(res)
		}

		for {
			select {
			case <-stopPush:
				return
			case <-flushCh:
				pushBatch(false)
			case <-flushTicker.C:
				pushBatch(false)
			case <-keepaliveTicker.C:
				pushBatch(true)
			}
		}
	}()

	runErr := b.AssistantChat(jobCtx, input, toolbox, emit)
	close(stopPush)
	<-pushDone

	// Drain any remaining queued events and report terminal status.
	status := "done"
	errMsg := ""
	if runErr != nil {
		if errors.Is(runErr, context.Canceled) {
			status = "cancelled"
		} else {
			status = "error"
			var fault *api.Fault
			if errors.As(runErr, &fault) && fault.Message != "" {
				errMsg = fault.Message
			} else {
				errMsg = runErr.Error()
			}
		}
	}

	finCtx, finCancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer finCancel()
	for {
		batch := takeBatch()
		mu.Lock()
		more := len(pending) > 0
		mu.Unlock()
		if more {
			if _, perr := b.options.Cloud.PushRemoteAssistantEvents(finCtx, jobID, batch, "", ""); perr != nil {
				// Even if draining an intermediate batch fails, still deliver the terminal status so the job does not hang.
				_, _ = b.options.Cloud.PushRemoteAssistantEvents(finCtx, jobID, nil, status, errMsg)
				break
			}
			continue
		}
		_, _ = b.options.Cloud.PushRemoteAssistantEvents(finCtx, jobID, batch, status, errMsg)
		break
	}
}

func remoteAssistantFault(err error) error {
	var re *cloud.RemoteError
	if errors.As(err, &re) {
		status := re.Status
		if status == 401 || status == 403 {
			status = 409
		} else if status < 400 || status >= 600 {
			status = 502
		}
		return &api.Fault{
			Status:  status,
			Code:    firstOf(re.Code, "remote_assistant_error"),
			Message: re.Error(),
			Cause:   err,
		}
	}
	return &api.Fault{
		Status:  502,
		Code:    "remote_assistant_error",
		Message: "连接远端设备失败：" + err.Error(),
		Cause:   err,
	}
}

func attachWidgetDeviceID(raw json.RawMessage, deviceID string) json.RawMessage {
	var obj map[string]any
	if json.Unmarshal(raw, &obj) != nil || obj == nil {
		return raw
	}
	if _, exists := obj["deviceId"]; !exists {
		obj["deviceId"] = deviceID
	}
	if updated, err := json.Marshal(obj); err == nil {
		return updated
	}
	return raw
}

func attachRemoteMeta(raw json.RawMessage, deviceID, deviceName string) json.RawMessage {
	var obj map[string]any
	if json.Unmarshal(raw, &obj) != nil || obj == nil {
		return raw
	}
	obj["remoteDeviceId"] = deviceID
	if deviceName != "" {
		obj["remoteDeviceName"] = deviceName
	}
	if updated, err := json.Marshal(obj); err == nil {
		return updated
	}
	return raw
}

func attachRemoteConfirm(raw json.RawMessage, deviceID, deviceName string) json.RawMessage {
	var obj map[string]any
	if json.Unmarshal(raw, &obj) != nil || obj == nil {
		return raw
	}
	obj["remoteDeviceId"] = deviceID
	if deviceName != "" {
		obj["remoteDeviceName"] = deviceName
	}
	if updated, err := json.Marshal(obj); err == nil {
		return updated
	}
	return raw
}

func rewriteRemoteHash(hash, deviceID string) string {
	trimmed := strings.TrimSpace(hash)
	if deviceID == "" || trimmed == "" || strings.HasPrefix(trimmed, "#/cloud/") {
		return hash
	}
	if strings.HasPrefix(trimmed, "#/monitors/") || strings.HasPrefix(trimmed, "#/boards/") || trimmed == "#/devices" {
		return "#/cloud/" + deviceID + "/" + strings.TrimPrefix(trimmed, "#/")
	}
	return hash
}

func rewriteRemoteNavigate(raw json.RawMessage, deviceID string) json.RawMessage {
	var obj map[string]any
	if json.Unmarshal(raw, &obj) != nil || obj == nil {
		return raw
	}
	if hash, ok := obj["hash"].(string); ok {
		obj["hash"] = rewriteRemoteHash(hash, deviceID)
	}
	if updated, err := json.Marshal(obj); err == nil {
		return updated
	}
	return raw
}

func rewriteRemoteChange(raw json.RawMessage, deviceID string) json.RawMessage {
	var obj map[string]any
	if json.Unmarshal(raw, &obj) != nil || obj == nil {
		return raw
	}
	if href, ok := obj["href"].(string); ok {
		obj["href"] = rewriteRemoteHash(href, deviceID)
	}
	if updated, err := json.Marshal(obj); err == nil {
		return updated
	}
	return raw
}

func rewriteRemoteUIAction(raw json.RawMessage, deviceID string) json.RawMessage {
	var obj map[string]any
	if json.Unmarshal(raw, &obj) != nil || obj == nil {
		return raw
	}
	if route, ok := obj["route"].(string); ok && route != "" {
		obj["route"] = rewriteRemoteHash(route, deviceID)
	}
	if href, ok := obj["href"].(string); ok && href != "" {
		obj["href"] = rewriteRemoteHash(href, deviceID)
	}
	if updated, err := json.Marshal(obj); err == nil {
		return updated
	}
	return raw
}

func firstLinePreview(s string, maxRunes int) string {
	trimmed := strings.TrimSpace(s)
	if idx := strings.IndexAny(trimmed, "\r\n"); idx >= 0 {
		trimmed = strings.TrimSpace(trimmed[:idx])
	}
	runes := []rune(trimmed)
	if len(runes) <= maxRunes {
		return trimmed
	}
	return string(runes[:maxRunes]) + "…"
}

func sleepCtx(ctx context.Context, d time.Duration) bool {
	t := time.NewTimer(d)
	defer t.Stop()
	select {
	case <-ctx.Done():
		return false
	case <-t.C:
		return true
	}
}

// coalesceRemoteEvents merges consecutive token/output delta frames before pushing to D1,
// cutting relay row writes by 5-10x while preserving exact event ordering and highest seq.
func coalesceRemoteEvents(events []cloud.RemoteAssistantEvent) []cloud.RemoteAssistantEvent {
	if len(events) < 2 {
		return events
	}
	out := make([]cloud.RemoteAssistantEvent, 0, len(events))
	for _, ev := range events {
		if len(out) > 0 {
			if merged, ok := mergeAdjacentRemoteEvent(out[len(out)-1], ev); ok {
				out[len(out)-1] = merged
				continue
			}
		}
		out = append(out, ev)
	}
	return out
}

func mergeAdjacentRemoteEvent(prev, next cloud.RemoteAssistantEvent) (cloud.RemoteAssistantEvent, bool) {
	if prev.Event != next.Event {
		return prev, false
	}
	switch prev.Event {
	case "text":
		var a, b map[string]any
		if json.Unmarshal(prev.Data, &a) != nil || json.Unmarshal(next.Data, &b) != nil {
			return prev, false
		}
		idA, _ := a["id"].(string)
		idB, _ := b["id"].(string)
		da, okA := a["delta"].(string)
		db, okB := b["delta"].(string)
		if idA != idB || !okA || !okB {
			return prev, false
		}
		a["delta"] = da + db
		if encoded, err := json.Marshal(a); err == nil {
			return cloud.RemoteAssistantEvent{Seq: next.Seq, Event: next.Event, Data: encoded}, true
		}
	case "reasoning", "commentary":
		var a, b map[string]any
		if json.Unmarshal(prev.Data, &a) != nil || json.Unmarshal(next.Data, &b) != nil {
			return prev, false
		}
		idA, _ := a["id"].(string)
		idB, _ := b["id"].(string)
		da, _ := a["delta"].(string)
		db, _ := b["delta"].(string)
		textA, _ := a["text"].(string)
		textB, _ := b["text"].(string)
		stA, _ := a["state"].(string)
		stB, _ := b["state"].(string)
		if idA != idB || textA != "" || textB != "" || da == "" || db == "" || stA != stB {
			return prev, false
		}
		a["delta"] = da + db
		if encoded, err := json.Marshal(a); err == nil {
			return cloud.RemoteAssistantEvent{Seq: next.Seq, Event: next.Event, Data: encoded}, true
		}
	case "command":
		var a, b map[string]any
		if json.Unmarshal(prev.Data, &a) != nil || json.Unmarshal(next.Data, &b) != nil {
			return prev, false
		}
		idA, _ := a["id"].(string)
		idB, _ := b["id"].(string)
		da, _ := a["outputDelta"].(string)
		db, _ := b["outputDelta"].(string)
		outA, _ := a["output"].(string)
		outB, _ := b["output"].(string)
		stA, _ := a["state"].(string)
		stB, _ := b["state"].(string)
		if idA == "" || idA != idB || da == "" || db == "" || outA != "" || outB != "" || stA != "running" || stB != "running" {
			return prev, false
		}
		a["outputDelta"] = da + db
		if encoded, err := json.Marshal(a); err == nil {
			return cloud.RemoteAssistantEvent{Seq: next.Seq, Event: next.Event, Data: encoded}, true
		}
	}
	return prev, false
}
