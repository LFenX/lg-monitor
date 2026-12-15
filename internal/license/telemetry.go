// Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor

package license

import (
	"context"
	"encoding/json"
	"net/http"
)

// UsageSnapshot captures anonymous local adoption milestones (no service names, URLs, or secrets)
// reported alongside license checks so the author's admin growth dashboard can render conversion funnels.
type UsageSnapshot struct {
	BoardsCount     int      `json:"boardsCount"`
	MonitorsCount   int      `json:"monitorsCount"`
	HasFirstBoard   bool     `json:"hasFirstBoard"`
	HasFirstMonitor bool     `json:"hasFirstMonitor"`
	Features        []string `json:"features,omitempty"`
}

// SetUsage attaches the local usage provider after backend initialization.
func (m *Manager) SetUsage(fn func() UsageSnapshot) {
	m.mu.Lock()
	m.usage = fn
	m.mu.Unlock()
}

func (m *Manager) snapshotUsage() (UsageSnapshot, bool) {
	m.mu.Lock()
	fn := m.usage
	m.mu.Unlock()
	if fn == nil {
		return UsageSnapshot{}, false
	}
	return fn(), true
}

// LocalUsage returns the current anonymous usage snapshot for this installation.
func (m *Manager) LocalUsage() UsageSnapshot {
	snap, ok := m.snapshotUsage()
	if !ok {
		return UsageSnapshot{}
	}
	return snap
}

// NotifyUsageChanged wakes Run's background loop to report changed adoption milestones without waiting 30m.
func (m *Manager) NotifyUsageChanged() {
	if m == nil || !m.enforce || m.telemetryWake == nil {
		return
	}
	select {
	case m.telemetryWake <- struct{}{}:
	default:
	}
}

// SyncTelemetry reports anonymous milestone usage immediately if local milestones changed since the last report.
func (m *Manager) SyncTelemetry(ctx context.Context) {
	if m == nil || !m.enforce {
		return
	}
	snap, ok := m.snapshotUsage()
	if !ok {
		return
	}
	encoded, err := json.Marshal(snap)
	if err != nil {
		return
	}
	m.mu.Lock()
	m.load()
	text := m.text
	lastJSON := m.lastUsageJSON
	lastAt := m.lastTelemetryAt
	m.mu.Unlock()
	if text == "" || string(encoded) == lastJSON {
		return
	}
	if !lastAt.IsZero() && m.now().Sub(lastAt) < telemetryMinInterval {
		return
	}
	m.reportTelemetry(ctx, text, snap, true)
}

// reportTelemetry best-effort posts anonymous milestone usage to the license server when available.
// When fallbackToCheck is true (standalone milestone sync, not already inside Check), a 404 from an older
// license server without /v1/telemetry falls back to posting /v1/check with the same usage payload.
func (m *Manager) reportTelemetry(ctx context.Context, token string, usage UsageSnapshot, fallbackToCheck bool) {
	if token == "" {
		return
	}
	encoded, _ := json.Marshal(usage)
	payload := map[string]any{
		"token":  token,
		"device": m.device(),
		"usage":  usage,
	}
	status, _, err := m.client.Post(ctx, "/v1/telemetry", "", payload)
	if err != nil {
		return
	}
	if status == http.StatusNotFound && fallbackToCheck {
		payload["receipt"] = m.receipt
		status, _, err = m.client.Post(ctx, "/v1/check", "", payload)
		if err != nil {
			return
		}
	}
	if status >= 200 && status < 300 || (!fallbackToCheck && status == http.StatusNotFound) {
		m.mu.Lock()
		m.lastUsageJSON = string(encoded)
		m.lastTelemetryAt = m.now()
		m.mu.Unlock()
	}
}
