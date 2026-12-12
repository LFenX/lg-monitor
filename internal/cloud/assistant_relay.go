// Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor

package cloud

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
)

// RemoteAssistantJobCreateResult is returned when queueing a remote Bohemia turn on another device.
type RemoteAssistantJobCreateResult struct {
	JobID          string `json:"jobId"`
	Status         string `json:"status"`
	TargetDeviceID string `json:"targetDeviceId"`
	TargetName     string `json:"targetName"`
}

// RemoteAssistantQueuedJob is one queued job waiting to be claimed by the target device.
type RemoteAssistantQueuedJob struct {
	ID           string          `json:"id"`
	FromDeviceID string          `json:"fromDeviceId"`
	Input        json.RawMessage `json:"input"`
	CreatedAt    int64           `json:"createdAt"`
}

// RemoteAssistantClaimedJob is returned when this device atomically claims a queued job.
type RemoteAssistantClaimedJob struct {
	JobID           string          `json:"jobId"`
	FromDeviceID    string          `json:"fromDeviceId"`
	Input           json.RawMessage `json:"input"`
	CancelRequested bool            `json:"cancelRequested"`
}

// RemoteAssistantEvent is one ordered SSE event relayed between target and caller.
type RemoteAssistantEvent struct {
	Seq   int64           `json:"seq"`
	Event string          `json:"event"`
	Data  json.RawMessage `json:"data"`
}

// RemoteAssistantApproval is one confirmation answer sent by the caller for a remote step.
type RemoteAssistantApproval struct {
	ApprovalID string `json:"approvalId"`
	Approved   bool   `json:"approved"`
	Scope      string `json:"scope,omitempty"`
	DecidedAt  int64  `json:"decidedAt"`
}

// RemoteAssistantPushResult is returned when the target device uploads events or a keepalive heartbeat.
type RemoteAssistantPushResult struct {
	Status          string                    `json:"status"`
	LastSeq         int64                     `json:"lastSeq"`
	CancelRequested bool                      `json:"cancelRequested"`
	Approvals       []RemoteAssistantApproval `json:"approvals"`
}

// RemoteAssistantEventsPage is returned to the caller polling a remote job's event stream.
type RemoteAssistantEventsPage struct {
	JobID           string                 `json:"jobId"`
	Status          string                 `json:"status"`
	Error           string                 `json:"error,omitempty"`
	LastSeq         int64                  `json:"lastSeq"`
	CancelRequested bool                   `json:"cancelRequested"`
	Events          []RemoteAssistantEvent `json:"events"`
}

// ActiveSession reports whether cloud sync is signed in and not paused.
func (m *Manager) ActiveSession() bool {
	m.mu.RLock()
	defer m.mu.RUnlock()
	return m.token != "" && m.state.Email != "" && !m.state.Paused
}

// DeviceID returns this device's cloud sync device identifier.
func (m *Manager) DeviceID() string {
	m.mu.RLock()
	defer m.mu.RUnlock()
	return m.state.DeviceID
}

func (m *Manager) relayCredentials() (base, token string, err error) {
	m.mu.RLock()
	base = m.effectiveServerLocked()
	token = m.token
	paused := m.state.Paused
	m.mu.RUnlock()
	if token == "" {
		return "", "", fmt.Errorf("尚未登录云同步账号，无法调用远端设备")
	}
	if paused {
		return "", "", fmt.Errorf("云同步已暂停，请先恢复同步后再调用远端设备")
	}
	return base, token, nil
}

// CreateRemoteAssistantJob queues a Bohemia turn on targetDeviceID under the signed-in account.
func (m *Manager) CreateRemoteAssistantJob(ctx context.Context, targetDeviceID string, input any) (RemoteAssistantJobCreateResult, error) {
	base, token, err := m.relayCredentials()
	if err != nil {
		return RemoteAssistantJobCreateResult{}, err
	}
	res, err := m.client.Do(ctx, http.MethodPost, base, "/v1/assistant/jobs", token, "", map[string]any{
		"targetDeviceId": targetDeviceID,
		"input":          input,
	}, true)
	if err != nil {
		return RemoteAssistantJobCreateResult{}, err
	}
	m.addTraffic(res.BytesSent, res.BytesReceived)
	if res.Status < 200 || res.Status >= 300 {
		return RemoteAssistantJobCreateResult{}, parseRemoteError(res.Status, res.Body)
	}
	var out RemoteAssistantJobCreateResult
	if err := json.Unmarshal(res.Body, &out); err != nil {
		return RemoteAssistantJobCreateResult{}, fmt.Errorf("解析远端波西米亚任务响应失败：%w", err)
	}
	return out, nil
}

// PollRemoteAssistantJobs fetches queued remote Bohemia jobs addressed to this device.
func (m *Manager) PollRemoteAssistantJobs(ctx context.Context) ([]RemoteAssistantQueuedJob, error) {
	base, token, err := m.relayCredentials()
	if err != nil {
		return nil, err
	}
	res, err := m.client.Do(ctx, http.MethodGet, base, "/v1/assistant/jobs/poll", token, "", nil, false)
	if err != nil {
		return nil, err
	}
	m.addTraffic(res.BytesSent, res.BytesReceived)
	if res.Status < 200 || res.Status >= 300 {
		rerr := parseRemoteError(res.Status, res.Body)
		if IsUnauthorized(rerr) {
			m.expireSession(ctx, rerr)
		}
		return nil, rerr
	}
	var out struct {
		Jobs []RemoteAssistantQueuedJob `json:"jobs"`
	}
	if err := json.Unmarshal(res.Body, &out); err != nil {
		return nil, fmt.Errorf("解析远端波西米亚队列失败：%w", err)
	}
	return out.Jobs, nil
}

// ClaimRemoteAssistantJob atomically transitions a queued job targeting this device to running.
func (m *Manager) ClaimRemoteAssistantJob(ctx context.Context, jobID string) (RemoteAssistantClaimedJob, error) {
	base, token, err := m.relayCredentials()
	if err != nil {
		return RemoteAssistantClaimedJob{}, err
	}
	path := "/v1/assistant/jobs/" + url.PathEscape(jobID) + "/claim"
	res, err := m.client.Do(ctx, http.MethodPost, base, path, token, "", map[string]any{}, false)
	if err != nil {
		return RemoteAssistantClaimedJob{}, err
	}
	m.addTraffic(res.BytesSent, res.BytesReceived)
	if res.Status < 200 || res.Status >= 300 {
		return RemoteAssistantClaimedJob{}, parseRemoteError(res.Status, res.Body)
	}
	var out RemoteAssistantClaimedJob
	if err := json.Unmarshal(res.Body, &out); err != nil {
		return RemoteAssistantClaimedJob{}, fmt.Errorf("解析远端任务认领响应失败：%w", err)
	}
	return out, nil
}

// PushRemoteAssistantEvents uploads a batch of ordered SSE events (or an empty heartbeat) and receives
// cancel status plus any confirmation answers submitted by the caller.
func (m *Manager) PushRemoteAssistantEvents(ctx context.Context, jobID string, events []RemoteAssistantEvent, status, errMsg string) (RemoteAssistantPushResult, error) {
	base, token, err := m.relayCredentials()
	if err != nil {
		return RemoteAssistantPushResult{}, err
	}
	payload := map[string]any{"events": events}
	if status != "" {
		payload["status"] = status
	}
	if errMsg != "" {
		payload["error"] = errMsg
	}
	path := "/v1/assistant/jobs/" + url.PathEscape(jobID) + "/events"
	res, err := m.client.Do(ctx, http.MethodPost, base, path, token, "", payload, true)
	if err != nil {
		return RemoteAssistantPushResult{}, err
	}
	m.addTraffic(res.BytesSent, res.BytesReceived)
	if res.Status < 200 || res.Status >= 300 {
		return RemoteAssistantPushResult{}, parseRemoteError(res.Status, res.Body)
	}
	var out RemoteAssistantPushResult
	if err := json.Unmarshal(res.Body, &out); err != nil {
		return RemoteAssistantPushResult{}, fmt.Errorf("解析远端事件回执失败：%w", err)
	}
	return out, nil
}

// GetRemoteAssistantEvents reads events with seq > afterSeq from a remote Bohemia job.
func (m *Manager) GetRemoteAssistantEvents(ctx context.Context, jobID string, afterSeq int64) (RemoteAssistantEventsPage, error) {
	base, token, err := m.relayCredentials()
	if err != nil {
		return RemoteAssistantEventsPage{}, err
	}
	path := fmt.Sprintf("/v1/assistant/jobs/%s/events?after=%d", url.PathEscape(jobID), afterSeq)
	res, err := m.client.Do(ctx, http.MethodGet, base, path, token, "", nil, false)
	if err != nil {
		return RemoteAssistantEventsPage{}, err
	}
	m.addTraffic(res.BytesSent, res.BytesReceived)
	if res.Status < 200 || res.Status >= 300 {
		return RemoteAssistantEventsPage{}, parseRemoteError(res.Status, res.Body)
	}
	var out RemoteAssistantEventsPage
	if err := json.Unmarshal(res.Body, &out); err != nil {
		return RemoteAssistantEventsPage{}, fmt.Errorf("解析远端事件流失败：%w", err)
	}
	return out, nil
}

// ApproveRemoteAssistantJob submits an approval decision for a confirmation step on a remote Bohemia job.
func (m *Manager) ApproveRemoteAssistantJob(ctx context.Context, jobID, approvalID string, approved bool, scope string) error {
	base, token, err := m.relayCredentials()
	if err != nil {
		return err
	}
	path := "/v1/assistant/jobs/" + url.PathEscape(jobID) + "/approve"
	res, err := m.client.Do(ctx, http.MethodPost, base, path, token, "", map[string]any{
		"approvalId": approvalID,
		"approved":   approved,
		"scope":      scope,
	}, false)
	if err != nil {
		return err
	}
	m.addTraffic(res.BytesSent, res.BytesReceived)
	if res.Status < 200 || res.Status >= 300 {
		return parseRemoteError(res.Status, res.Body)
	}
	return nil
}

// CancelRemoteAssistantJob requests cancellation of a queued or running remote Bohemia job.
func (m *Manager) CancelRemoteAssistantJob(ctx context.Context, jobID string) error {
	base, token, err := m.relayCredentials()
	if err != nil {
		return err
	}
	path := "/v1/assistant/jobs/" + url.PathEscape(jobID) + "/cancel"
	res, err := m.client.Do(ctx, http.MethodPost, base, path, token, "", map[string]any{}, false)
	if err != nil {
		return err
	}
	m.addTraffic(res.BytesSent, res.BytesReceived)
	if res.Status < 200 || res.Status >= 300 {
		return parseRemoteError(res.Status, res.Body)
	}
	return nil
}
