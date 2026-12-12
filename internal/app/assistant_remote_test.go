// Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor

package app

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/LFenX/lg-monitor/internal/api"
	"github.com/LFenX/lg-monitor/internal/cloud"
	"github.com/LFenX/lg-monitor/internal/codex"
	"github.com/LFenX/lg-monitor/internal/config"
)

func TestAssistantDetachedRunSurvivesDisconnectAndReplays(t *testing.T) {
	f := newAPIFixture(t)
	f.samples(t)
	rt := &fakeCodexRuntime{probe: defaultFakeProbe()}
	f.backend.options.Codex = rt
	f.request(t, "PUT", "/api/v1/assistant", "config", `{"action":"auto_detect"}`, 200)

	server := httptest.NewServer(f.server)
	t.Cleanup(func() {
		f.server.Close()
		server.Close()
	})

	clientDisconnected := make(chan struct{})
	turnFinished := make(chan error, 1)

	rt.onTurn = func(ctx context.Context, _ codex.TurnRequest, cb codex.Callbacks) error {
		_ = cb.OnThreadReady("thr-detached-1", "0.177.1", "gpt-5.3-codex")
		_ = cb.OnReasoning("r1", "**Inspecting monitors**\nChecking service list.", "", "running")
		// Wait until the first HTTP client intentionally disconnects (simulating leaving #/assistant).
		select {
		case <-clientDisconnected:
		case <-time.After(5 * time.Second):
			return fmt.Errorf("client never disconnected")
		}
		if ctx.Err() != nil {
			err := fmt.Errorf("detached run context was canceled on HTTP disconnect: %w", ctx.Err())
			turnFinished <- err
			return err
		}
		_ = cb.OnDynamicToolCall(ctx, "c-list", "list_monitors", json.RawMessage(`{}`))
		_ = cb.OnTextDelta("ans-1", "后台会话已完整执行完毕，没有中断。")
		turnFinished <- nil
		return nil
	}

	reqCtx, cancelReq := context.WithCancel(context.Background())
	req, _ := http.NewRequestWithContext(reqCtx, http.MethodPost, server.URL+"/api/v1/assistant/chat", strings.NewReader(`{"messages":[{"role":"user","text":"检查所有服务"}]}`))
	req.Header.Set("Authorization", "Bearer fake-config")
	req.Header.Set("Content-Type", "application/json")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}

	// Read until we have runId and reasoning event, then abort the HTTP connection!
	scanner := bufio.NewScanner(resp.Body)
	var runID string
	var lastSeq string
	var evName string
	for scanner.Scan() {
		line := scanner.Text()
		if v, ok := strings.CutPrefix(line, "id: "); ok {
			lastSeq = v
		} else if v, ok := strings.CutPrefix(line, "event: "); ok {
			evName = v
		} else if v, ok := strings.CutPrefix(line, "data: "); ok {
			if evName == "run" {
				var p struct {
					RunID string `json:"runId"`
				}
				_ = json.Unmarshal([]byte(v), &p)
				runID = p.RunID
			}
			if evName == "reasoning" {
				break
			}
		}
	}
	cancelReq()
	resp.Body.Close()
	close(clientDisconnected)

	if runID == "" {
		t.Fatal("missing runId from initial SSE stream")
	}

	// Wait for background turn to finish cleanly despite HTTP disconnect.
	if err := <-turnFinished; err != nil {
		t.Fatal(err)
	}

	// Reattach using after=<lastSeq> and confirm all missed events replay cleanly.
	reReq, _ := http.NewRequest(http.MethodGet, server.URL+"/api/v1/assistant/runs/"+runID+"/events?after="+lastSeq, nil)
	reReq.Header.Set("Authorization", "Bearer fake-config")
	reResp, err := http.DefaultClient.Do(reReq)
	if err != nil {
		t.Fatal(err)
	}
	defer reResp.Body.Close()
	if reResp.StatusCode != 200 {
		t.Fatalf("reattach status=%d", reResp.StatusCode)
	}

	reEvents := map[string][]string{}
	sc2 := bufio.NewScanner(reResp.Body)
	name := ""
	for sc2.Scan() {
		line := sc2.Text()
		if v, ok := strings.CutPrefix(line, "event: "); ok {
			name = v
		} else if v, ok := strings.CutPrefix(line, "data: "); ok {
			reEvents[name] = append(reEvents[name], v)
		}
	}
	if len(reEvents["text"]) == 0 || !strings.Contains(reEvents["text"][0], "后台会话已完整执行完毕") {
		t.Fatalf("replayed text missing: %v", reEvents)
	}
	if len(reEvents["widget"]) == 0 || !strings.Contains(reEvents["widget"][0], `"source":"auto"`) {
		t.Fatalf("expected auto-tagged widget on replay: %v", reEvents["widget"])
	}
	if len(reEvents["done"]) != 1 {
		t.Fatalf("expected done on replay: %v", reEvents)
	}
}

func TestAssistantDetachedRunExplicitCancel(t *testing.T) {
	f := newAPIFixture(t)
	rt := &fakeCodexRuntime{probe: defaultFakeProbe()}
	f.backend.options.Codex = rt
	f.request(t, "PUT", "/api/v1/assistant", "config", `{"action":"auto_detect"}`, 200)

	server := httptest.NewServer(f.server)
	t.Cleanup(func() {
		f.server.Close()
		server.Close()
	})

	ctxCanceled := make(chan bool, 1)
	rt.onTurn = func(ctx context.Context, _ codex.TurnRequest, cb codex.Callbacks) error {
		_ = cb.OnThreadReady("thr-cancel-1", "0.177.1", "gpt-5.3-codex")
		<-ctx.Done()
		ctxCanceled <- true
		return ctx.Err()
	}

	req, _ := http.NewRequest(http.MethodPost, server.URL+"/api/v1/assistant/chat", strings.NewReader(`{"messages":[{"role":"user","text":"一直等着"}]}`))
	req.Header.Set("Authorization", "Bearer fake-config")
	req.Header.Set("Content-Type", "application/json")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()

	var runID string
	var donePayload string
	sc := bufio.NewScanner(resp.Body)
	evName := ""
	for sc.Scan() {
		line := sc.Text()
		if v, ok := strings.CutPrefix(line, "event: "); ok {
			evName = v
		} else if v, ok := strings.CutPrefix(line, "data: "); ok {
			if evName == "run" && runID == "" {
				var p struct {
					RunID string `json:"runId"`
				}
				_ = json.Unmarshal([]byte(v), &p)
				runID = p.RunID
				// Actively cancel the detached run via API.
				cancelReq, _ := http.NewRequest(http.MethodPost, server.URL+"/api/v1/assistant/runs/"+runID+"/cancel", strings.NewReader(`{}`))
				cancelReq.Header.Set("Authorization", "Bearer fake-config")
				cancelResp, cerr := http.DefaultClient.Do(cancelReq)
				if cerr != nil || cancelResp.StatusCode != 200 {
					t.Fatalf("cancel failed: resp=%v err=%v", cancelResp, cerr)
				}
				cancelResp.Body.Close()
			}
			if evName == "done" {
				donePayload = v
			}
		}
	}

	select {
	case <-ctxCanceled:
	case <-time.After(3 * time.Second):
		t.Fatal("Codex turn context was not canceled")
	}
	if !strings.Contains(donePayload, `"cancelled":true`) {
		t.Fatalf("expected cancelled done event, got %q", donePayload)
	}
}

// memoryCloudRelay simulates the Cloudflare sync-worker in memory for multi-device remote Bohemia tests.
type memoryCloudRelay struct {
	mu      sync.Mutex
	tokens  map[string]string // token -> deviceID
	devices map[string]*cloud.RemoteDevicePayload
	seq     int64
	jobs    map[string]*memRelayJob
	nextJob int
}

type memRelayJob struct {
	id              string
	fromDeviceID    string
	targetDeviceID  string
	status          string
	input           json.RawMessage
	cancelRequested bool
	lastSeq         int64
	errorMsg        string
	events          []cloud.RemoteAssistantEvent
	approvals       map[string]cloud.RemoteAssistantApproval
}

func newMemoryCloudRelay() *memoryCloudRelay {
	return &memoryCloudRelay{
		tokens:  map[string]string{},
		devices: map[string]*cloud.RemoteDevicePayload{},
		jobs:    map[string]*memRelayJob{},
	}
}

func (m *memoryCloudRelay) Do(_ context.Context, method, _, path, token, _ string, body any, _ bool) (cloud.ClientResult, error) {
	m.mu.Lock()
	defer m.mu.Unlock()

	rawBody, _ := json.Marshal(body)
	jsonRes := func(status int, payload any) cloud.ClientResult {
		b, _ := json.Marshal(payload)
		return cloud.ClientResult{Status: status, Body: b}
	}

	if method == http.MethodPost && path == "/v1/auth/otp/verify" {
		var p struct {
			Email  string                `json:"email"`
			Device cloud.DeviceMetaInput `json:"device"`
		}
		_ = json.Unmarshal(rawBody, &p)
		tok := "tok-" + p.Device.ID
		m.tokens[tok] = p.Device.ID
		m.devices[p.Device.ID] = &cloud.RemoteDevicePayload{
			ID:      p.Device.ID,
			Name:    p.Device.Name,
			OS:      p.Device.OS,
			Version: p.Device.Version,
			Online:  true,
		}
		return jsonRes(200, map[string]any{
			"token": tok,
			"user":  map[string]any{"id": "usr-1", "email": p.Email, "hasPassword": false},
			"device": map[string]any{
				"id": p.Device.ID, "name": p.Device.Name,
			},
			"binding": "new",
		}), nil
	}

	devID := m.tokens[token]
	if devID == "" {
		return jsonRes(401, map[string]any{"error": map[string]string{"code": "unauthorized", "message": "未登录"}}), nil
	}

	if method == http.MethodPost && path == "/v1/sync/push" {
		var req cloud.SyncPushRequest
		_ = json.Unmarshal(rawBody, &req)
		dev := m.devices[devID]
		if req.Device != nil && req.Device.Name != "" {
			dev.Name = req.Device.Name
		}
		if req.Meta != nil {
			dev.Meta = req.Meta
			dev.MetaHash = req.MetaHash
		}
		if req.State != nil {
			dev.State = req.State
			dev.StateHash = req.StateHash
		}
		m.seq++
		dev.Seq = m.seq
		dev.Online = true
		return jsonRes(200, cloud.SyncPushResponse{OK: true, Seq: m.seq, ServerTime: time.Now().UnixMilli()}), nil
	}

	if method == http.MethodGet && strings.HasPrefix(path, "/v1/sync/snapshot") {
		list := make([]cloud.RemoteDevicePayload, 0, len(m.devices))
		for _, dev := range m.devices {
			cp := *dev
			cp.IsCurrent = dev.ID == devID
			list = append(list, cp)
		}
		return jsonRes(200, cloud.SyncSnapshotResponse{Seq: m.seq, ServerTime: time.Now().UnixMilli(), Devices: list}), nil
	}

	if method == http.MethodPost && path == "/v1/assistant/jobs" {
		var req struct {
			TargetDeviceID string          `json:"targetDeviceId"`
			Input          json.RawMessage `json:"input"`
		}
		_ = json.Unmarshal(rawBody, &req)
		target := m.devices[req.TargetDeviceID]
		if target == nil {
			return jsonRes(404, map[string]any{"error": map[string]string{"code": "device_not_found", "message": "账号下没有这台设备"}}), nil
		}
		if target.State == nil || target.State.Assistant == nil || !target.State.Assistant.Ready || !target.State.Assistant.RPC {
			return jsonRes(409, map[string]any{"error": map[string]string{"code": "target_not_ready", "message": "目标设备尚未接入 Codex"}}), nil
		}
		m.nextJob++
		jid := fmt.Sprintf("ajob_%d", m.nextJob)
		m.jobs[jid] = &memRelayJob{
			id:             jid,
			fromDeviceID:   devID,
			targetDeviceID: req.TargetDeviceID,
			status:         "queued",
			input:          req.Input,
			approvals:      map[string]cloud.RemoteAssistantApproval{},
		}
		return jsonRes(200, cloud.RemoteAssistantJobCreateResult{
			JobID: jid, Status: "queued", TargetDeviceID: req.TargetDeviceID, TargetName: target.Name,
		}), nil
	}

	if method == http.MethodGet && path == "/v1/assistant/jobs/poll" {
		queued := []cloud.RemoteAssistantQueuedJob{}
		for _, j := range m.jobs {
			if j.targetDeviceID == devID && j.status == "queued" {
				queued = append(queued, cloud.RemoteAssistantQueuedJob{ID: j.id, FromDeviceID: j.fromDeviceID, Input: j.input})
			}
		}
		return jsonRes(200, map[string]any{"jobs": queued}), nil
	}

	if strings.HasPrefix(path, "/v1/assistant/jobs/") {
		rest := strings.TrimPrefix(path, "/v1/assistant/jobs/")
		u, _ := url.Parse("http://x/" + rest)
		parts := strings.Split(strings.TrimPrefix(u.Path, "/"), "/")
		if len(parts) == 2 {
			jid, action := parts[0], parts[1]
			job := m.jobs[jid]
			if job == nil {
				return jsonRes(404, map[string]any{"error": map[string]string{"code": "job_not_found", "message": "任务不存在"}}), nil
			}
			switch {
			case action == "claim" && method == http.MethodPost:
				if job.targetDeviceID != devID || job.status != "queued" {
					return jsonRes(409, map[string]any{"error": map[string]string{"code": "already_claimed", "message": "已被领取"}}), nil
				}
				job.status = "running"
				return jsonRes(200, cloud.RemoteAssistantClaimedJob{
					JobID: job.id, FromDeviceID: job.fromDeviceID, Input: job.input, CancelRequested: job.cancelRequested,
				}), nil
			case action == "events" && method == http.MethodPost:
				if job.targetDeviceID != devID {
					return jsonRes(404, map[string]any{"error": map[string]string{"code": "job_not_found", "message": "无权上报"}}), nil
				}
				var req struct {
					Events []cloud.RemoteAssistantEvent `json:"events"`
					Status string                       `json:"status"`
					Error  string                       `json:"error"`
				}
				_ = json.Unmarshal(rawBody, &req)
				for _, ev := range req.Events {
					if ev.Seq > job.lastSeq {
						job.events = append(job.events, ev)
						job.lastSeq = ev.Seq
					}
				}
				if req.Status != "" {
					job.status = req.Status
				}
				if req.Error != "" {
					job.errorMsg = req.Error
				}
				approvals := make([]cloud.RemoteAssistantApproval, 0, len(job.approvals))
				for _, a := range job.approvals {
					approvals = append(approvals, a)
				}
				return jsonRes(200, cloud.RemoteAssistantPushResult{
					Status: job.status, LastSeq: job.lastSeq, CancelRequested: job.cancelRequested, Approvals: approvals,
				}), nil
			case action == "events" && method == http.MethodGet:
				after := int64(0)
				_, _ = fmt.Sscan(u.Query().Get("after"), &after)
				var slice []cloud.RemoteAssistantEvent
				for _, ev := range job.events {
					if ev.Seq > after {
						slice = append(slice, ev)
					}
				}
				return jsonRes(200, cloud.RemoteAssistantEventsPage{
					JobID: job.id, Status: job.status, Error: job.errorMsg, LastSeq: job.lastSeq, CancelRequested: job.cancelRequested, Events: slice,
				}), nil
			case action == "approve" && method == http.MethodPost:
				var req struct {
					ApprovalID string `json:"approvalId"`
					Approved   bool   `json:"approved"`
					Scope      string `json:"scope"`
				}
				_ = json.Unmarshal(rawBody, &req)
				job.approvals[req.ApprovalID] = cloud.RemoteAssistantApproval{
					ApprovalID: req.ApprovalID, Approved: req.Approved, Scope: req.Scope,
				}
				return jsonRes(200, map[string]bool{"ok": true}), nil
			case action == "cancel" && method == http.MethodPost:
				job.cancelRequested = true
				if job.status == "queued" {
					job.status = "cancelled"
				}
				return jsonRes(200, map[string]any{"ok": true, "status": job.status}), nil
			}
		}
	}

	return jsonRes(404, map[string]any{"error": map[string]string{"code": "not_found", "message": "not found"}}), nil
}

func TestAssistantCrossDeviceRemoteRelayWithApprovalAndWidgets(t *testing.T) {
	relay := newMemoryCloudRelay()

	// Device A (caller): NO local Codex configured at all!
	devA := newAPIFixture(t)
	cloudA := cloud.NewManager(cloud.Options{Home: t.TempDir(), Version: "0.32.0", Secrets: &apiVault{values: map[string][]byte{}}, Client: relay})
	devA.backend.options.Cloud = cloudA
	devA.backend.options.RemoteAssistantPollInterval = 25 * time.Millisecond
	cloudA.SetProvider(devA.backend)
	if _, err := cloudA.VerifyOTP(context.Background(), "owner@example.com", "123456", "主力 Mac", true); err != nil {
		t.Fatal(err)
	}

	// Device B (target): has local Codex connected + monitored services!
	devB := newAPIFixture(t)
	devB.samples(t)
	rtB := &fakeCodexRuntime{probe: defaultFakeProbe()}
	devB.backend.options.Codex = rtB
	devB.backend.options.RemoteAssistantPollInterval = 25 * time.Millisecond
	cloudB := cloud.NewManager(cloud.Options{Home: t.TempDir(), Version: "0.32.0", Secrets: &apiVault{values: map[string][]byte{}}, Client: relay})
	devB.backend.options.Cloud = cloudB
	cloudB.SetProvider(devB.backend)
	if _, err := cloudB.VerifyOTP(context.Background(), "owner@example.com", "123456", "公司 Win", true); err != nil {
		t.Fatal(err)
	}
	devB.request(t, "PUT", "/api/v1/assistant", "config", `{"action":"auto_detect"}`, 200)

	// Push Device B's state (including AssistantCap) and pull it onto Device A.
	if err := cloudB.PushOnce(context.Background(), true); err != nil {
		t.Fatal(err)
	}
	if err := cloudA.PullOnce(context.Background()); err != nil {
		t.Fatal(err)
	}

	// Device A's GET /api/v1/assistant must show local (unready) + Device B (codexReady: true).
	var statusA api.AssistantStatus
	if err := json.Unmarshal(devA.request(t, "GET", "/api/v1/assistant", "read", "", 200).Body.Bytes(), &statusA); err != nil {
		t.Fatal(err)
	}
	if statusA.Configured {
		t.Fatal("expected Device A local Codex to be unconfigured")
	}
	var remoteTarget *api.AssistantTarget
	for i := range statusA.Targets {
		if statusA.Targets[i].ID == cloudB.DeviceID() {
			remoteTarget = &statusA.Targets[i]
		}
	}
	if remoteTarget == nil || !remoteTarget.CodexReady || remoteTarget.Name != "公司 Win" {
		t.Fatalf("expected ready remote target for Device B, got targets=%+v", statusA.Targets)
	}

	// Start Device B's background remote worker.
	workerCtx, stopWorker := context.WithCancel(context.Background())
	workerDone := make(chan struct{})
	go func() {
		defer close(workerDone)
		devB.backend.RunRemoteAssistantWorker(workerCtx, devB.server.LocalAssistantToolbox)
	}()
	t.Cleanup(func() {
		stopWorker()
		<-workerDone
		devA.server.Close()
		devB.server.Close()
	})

	var approvedOnB codex.ApprovalResponse
	rtB.onTurn = func(ctx context.Context, req codex.TurnRequest, cb codex.Callbacks) error {
		_ = cb.OnThreadReady("thr-remote-b-1", "0.177.1", "gpt-5.3-codex")
		_ = cb.OnReasoning("r1", "**Inspecting remote services**\nChecking local monitors on Company Win.", "", "done")
		res := cb.OnDynamicToolCall(ctx, "c-mon", "list_monitors", json.RawMessage(`{}`))
		if !res.Success {
			return fmt.Errorf("local list_monitors on target failed: %s", res.Output)
		}
		approvedOnB = cb.OnApproval(ctx, codex.ApprovalRequest{
			Kind:    "command",
			CallID:  "cmd-fix-1",
			Command: "Restart-Service web",
			Cwd:     `D:\apps`,
			Reason:  "重启异常服务",
			Summary: "执行本机命令",
		})
		if !approvedOnB.Approved {
			return fmt.Errorf("approval was not delivered to Device B")
		}
		_ = cb.OnTextDelta("ans-1", "已在公司 Win 上检查并重启完成。")
		return nil
	}

	srvA := httptest.NewServer(devA.server)
	t.Cleanup(srvA.Close)

	// Device A calls /api/v1/assistant/chat targeting Device B!
	chatBody, _ := json.Marshal(api.AssistantInput{
		DeviceID: cloudB.DeviceID(),
		Messages: []api.AssistantMessage{{Role: "user", Text: "检查并重启公司电脑的服务"}},
	})
	req, _ := http.NewRequest(http.MethodPost, srvA.URL+"/api/v1/assistant/chat", strings.NewReader(string(chatBody)))
	req.Header.Set("Authorization", "Bearer fake-config")
	req.Header.Set("Content-Type", "application/json")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()

	events := map[string][]string{}
	sc := bufio.NewScanner(resp.Body)
	evName := ""
	for sc.Scan() {
		line := sc.Text()
		if v, ok := strings.CutPrefix(line, "event: "); ok {
			evName = v
		} else if v, ok := strings.CutPrefix(line, "data: "); ok {
			events[evName] = append(events[evName], v)
			if evName == "confirm" {
				var cf struct {
					ID string `json:"id"`
				}
				_ = json.Unmarshal([]byte(v), &cf)
				ansBody, _ := json.Marshal(map[string]any{"id": cf.ID, "approve": true, "scope": "once"})
				cReq, _ := http.NewRequest(http.MethodPost, srvA.URL+"/api/v1/assistant/confirm", strings.NewReader(string(ansBody)))
				cReq.Header.Set("Authorization", "Bearer fake-config")
				cReq.Header.Set("Content-Type", "application/json")
				cResp, cerr := http.DefaultClient.Do(cReq)
				if cerr != nil || cResp.StatusCode != 200 {
					t.Fatalf("remote confirm failed: resp=%v err=%v", cResp, cerr)
				}
				cResp.Body.Close()
			}
		}
	}

	if !approvedOnB.Approved || approvedOnB.Scope != "once" {
		t.Fatalf("Device B approval mismatch: %+v", approvedOnB)
	}
	if len(events["text"]) == 0 || !strings.Contains(events["text"][0], "已在公司 Win 上检查并重启完成") {
		t.Fatalf("missing remote text: %v", events)
	}
	if len(events["widget"]) == 0 || !strings.Contains(events["widget"][0], `"deviceId":"`+cloudB.DeviceID()+`"`) {
		t.Fatalf("expected widget tagged with remote deviceId, got: %v", events["widget"])
	}
	if len(events["done"]) != 1 {
		t.Fatalf("expected clean done event, got: %v", events["done"])
	}
}

func TestCoalesceRemoteEventsAndRewrites(t *testing.T) {
	raw := []cloud.RemoteAssistantEvent{
		{Seq: 1, Event: "text", Data: json.RawMessage(`{"delta":"你"}`)},
		{Seq: 2, Event: "text", Data: json.RawMessage(`{"delta":"好"}`)},
		{Seq: 3, Event: "text", Data: json.RawMessage(`{"delta":"！"}`)},
		{Seq: 4, Event: "reasoning", Data: json.RawMessage(`{"id":"r1","delta":"先查","state":"running"}`)},
		{Seq: 5, Event: "reasoning", Data: json.RawMessage(`{"id":"r1","delta":"端口","state":"running"}`)},
		{Seq: 6, Event: "command", Data: json.RawMessage(`{"id":"c1","outputDelta":"line1\n","state":"running"}`)},
		{Seq: 7, Event: "command", Data: json.RawMessage(`{"id":"c1","outputDelta":"line2\n","state":"running"}`)},
		{Seq: 8, Event: "command", Data: json.RawMessage(`{"id":"c1","output":"line1\nline2\n","state":"done"}`)},
	}
	merged := coalesceRemoteEvents(raw)
	if len(merged) != 4 {
		t.Fatalf("expected 4 coalesced frames, got %d: %+v", len(merged), merged)
	}
	if merged[0].Seq != 3 || !strings.Contains(string(merged[0].Data), `"delta":"你好！"`) {
		t.Fatalf("unexpected text merge: %+v", merged[0])
	}
	if merged[1].Seq != 5 || !strings.Contains(string(merged[1].Data), `"delta":"先查端口"`) {
		t.Fatalf("unexpected reasoning merge: %+v", merged[1])
	}
	if merged[2].Seq != 7 || !strings.Contains(string(merged[2].Data), `line1\nline2\n`) {
		t.Fatalf("unexpected command delta merge: %+v", merged[2])
	}
	if merged[3].Seq != 8 {
		t.Fatalf("terminal command event should stay separate: %+v", merged[3])
	}

	nav := rewriteRemoteNavigate(json.RawMessage(`{"hash":"#/monitors/web"}`), "dev-remote")
	if !strings.Contains(string(nav), `"#/cloud/dev-remote/monitors/web"`) {
		t.Fatalf("navigate rewrite failed: %s", nav)
	}
	chg := rewriteRemoteChange(json.RawMessage(`{"id":"c1","href":"#/boards/prod"}`), "dev-remote")
	if !strings.Contains(string(chg), `"#/cloud/dev-remote/boards/prod"`) {
		t.Fatalf("change rewrite failed: %s", chg)
	}
	cf := attachRemoteConfirm(json.RawMessage(`{"id":"a1","label":"执行本机命令"}`), "dev-remote", "公司 Win")
	if !strings.Contains(string(cf), `"remoteDeviceName":"公司 Win"`) {
		t.Fatalf("confirm remote host tag failed: %s", cf)
	}
}

func TestAssistantActiveRunCrossTabAttach(t *testing.T) {
	started := make(chan struct{})
	release := make(chan struct{})
	f := newAPIFixture(t)
	rt := &fakeCodexRuntime{probe: defaultFakeProbe()}
	rt.onTurn = func(ctx context.Context, req codex.TurnRequest, cb codex.Callbacks) error {
		_ = cb.OnThreadReady("thr-active", "0.177.1", "gpt-6.3-astra")
		_ = cb.OnTextDelta("a1", "第一段")
		close(started)
		<-release
		_ = cb.OnTextDelta("a1", "第二段")
		return nil
	}
	f.backend.options.Codex = rt
	f.request(t, "PUT", "/api/v1/assistant", "config", `{"action":"auto_detect"}`, 200)

	srv := httptest.NewServer(f.server)
	t.Cleanup(func() {
		f.server.Close()
		srv.Close()
	})

	chatBody, _ := json.Marshal(api.AssistantInput{
		Messages: []api.AssistantMessage{{Role: "user", Text: "跨标签页续接测试"}},
	})
	req, _ := http.NewRequest(http.MethodPost, srv.URL+"/api/v1/assistant/chat", strings.NewReader(string(chatBody)))
	req.Header.Set("Authorization", "Bearer fake-config")
	req.Header.Set("Content-Type", "application/json")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	<-started

	// Second tab attaches via /api/v1/assistant/runs/active/events without knowing the runId!
	activeReq, _ := http.NewRequest(http.MethodGet, srv.URL+"/api/v1/assistant/runs/active/events", nil)
	activeReq.Header.Set("Authorization", "Bearer fake-config")
	activeResp, err := http.DefaultClient.Do(activeReq)
	if err != nil {
		t.Fatal(err)
	}
	defer activeResp.Body.Close()
	if activeResp.StatusCode != 200 {
		t.Fatalf("active attach status = %d", activeResp.StatusCode)
	}
	close(release)
	raw, _ := io.ReadAll(activeResp.Body)
	body := string(raw)
	if !strings.Contains(body, "跨标签页续接测试") || !strings.Contains(body, "第一段") || !strings.Contains(body, "第二段") {
		t.Fatalf("cross-tab active stream missing content:\n%s", body)
	}
}

type countingProbeCodex struct {
	calls atomic.Int32
	gate  chan struct{}
	res   codex.ProbeResult
}

func (c *countingProbeCodex) Probe(ctx context.Context, cfg codex.LaunchConfig) (codex.ProbeResult, error) {
	c.calls.Add(1)
	if c.gate != nil {
		<-c.gate
	}
	return c.res, nil
}

func (c *countingProbeCodex) RunTurn(ctx context.Context, req codex.TurnRequest, cb codex.Callbacks) error {
	return nil
}

func TestCodexProbeSingleflightAndSWR(t *testing.T) {
	f := newAPIFixture(t)
	now := time.Date(2026, 12, 13, 2, 0, 0, 0, time.UTC)
	var nowMu sync.Mutex
	f.backend.options.Now = func() time.Time {
		nowMu.Lock()
		defer nowMu.Unlock()
		return now
	}
	gate := make(chan struct{})
	stub := &countingProbeCodex{
		gate: gate,
		res:  defaultFakeProbe(),
	}
	f.backend.options.Codex = stub

	settings := config.AssistantSettings{Connected: true}
	var wg sync.WaitGroup
	for i := 0; i < 4; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			res := f.backend.probeCodexCached(context.Background(), settings, false)
			if !res.Installed || !res.LoggedIn {
				t.Errorf("unexpected probe result: %+v", res)
			}
		}()
	}
	time.Sleep(25 * time.Millisecond)
	close(gate)
	wg.Wait()
	if got := stub.calls.Load(); got != 1 {
		t.Fatalf("expected 4 concurrent probes to deduplicate to 1 call, got %d", got)
	}

	// Advance past 5-min TTL: SWR should return cached result immediately and trigger 1 background refresh.
	nowMu.Lock()
	now = now.Add(6 * time.Minute)
	nowMu.Unlock()
	res := f.backend.probeCodexCached(context.Background(), settings, false)
	if !res.Installed || !res.LoggedIn {
		t.Fatalf("SWR returned unexpected result: %+v", res)
	}
	f.backend.background.Wait()
	if got := stub.calls.Load(); got != 2 {
		t.Fatalf("expected SWR background refresh to trigger 1 additional call, got %d", got)
	}
}
