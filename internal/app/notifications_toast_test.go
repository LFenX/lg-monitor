// Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor

package app

import (
	"context"
	"encoding/json"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/LFenX/lg-monitor/internal/api"
	"github.com/LFenX/lg-monitor/internal/config"
	"github.com/LFenX/lg-monitor/internal/notify"
	"github.com/LFenX/lg-monitor/internal/rules"
)

type testToastClient struct {
	mu     sync.Mutex
	values []notify.Toast
	result notify.ToastResult
	err    error
}

func (c *testToastClient) Show(_ context.Context, value notify.Toast) (notify.ToastResult, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.values = append(c.values, value)
	return c.result, c.err
}

func (c *testToastClient) snapshot() []notify.Toast {
	c.mu.Lock()
	defer c.mu.Unlock()
	return append([]notify.Toast(nil), c.values...)
}

func TestToastQueuePersistsSubmissionOrSkipAndDoesNotReplayIt(t *testing.T) {
	for _, skipped := range []bool{false, true} {
		t.Run(map[bool]string{false: "submitted", true: "skipped"}[skipped], func(t *testing.T) {
			f := newRuntimeFixture(t)
			f.files["notifiers.yaml"].Data = []byte("notifiers: [{id: test-channel, type: toast}]\n")
			if err := f.opts.Config.(*config.Manager).Reload(); err != nil {
				t.Fatal(err)
			}
			alert := seedUnsent(t, f, false)
			client := &testToastClient{result: notify.ToastResult{Skipped: skipped}}
			if skipped {
				client.result.Reason = "没有登录用户"
			}
			q := policyQueue(t, f)
			q.toast = client
			if err := q.Enqueue(context.Background(), alert); err != nil {
				t.Fatal(err)
			}
			close(q.jobs)
			if err := q.run(context.Background()); err != nil {
				t.Fatal(err)
			}
			attempt := receiveRuntime(t, f.db.attempts)
			if attempt.OK == skipped || attempt.Skipped != skipped || attempt.MessageID != "" || len(client.values) != 1 || f.factories.Load() != 0 || !strings.Contains(client.values[0].Title, "严重告警") {
				t.Fatalf("toast audit=%+v values=%+v factories=%d", attempt, client.values, f.factories.Load())
			}
			restored := policyQueue(t, f)
			restored.toast = client
			if err := restored.replay(context.Background()); err != nil || len(restored.jobs) != 0 {
				t.Fatalf("already handled toast replayed: %d, %v", len(restored.jobs), err)
			}
		})
	}
}

func TestToastHTTPTestUsesConfigScopeAndReportsSkip(t *testing.T) {
	for _, skipped := range []bool{false, true} {
		t.Run(map[bool]string{false: "submitted", true: "skipped"}[skipped], func(t *testing.T) {
			f := newAPIFixture(t)
			f.files.MapFS["notifiers.yaml"].Data = []byte("notifiers: [{id: fake-channel, type: toast}]\n")
			if err := f.manager.Reload(); err != nil {
				t.Fatal(err)
			}
			if skipped {
				f.toast.result = notify.ToastResult{Skipped: true, Reason: "没有登录用户"}
			}
			path := "/api/v1/notifiers/fake-channel/test"
			f.request(t, "POST", path, "read", `{}`, 403)
			response := f.request(t, "POST", path, "config", `{}`, 200)
			var result api.Confirmation
			if err := json.Unmarshal(response.Body.Bytes(), &result); err != nil || result.OK == skipped || len(f.toast.values) != 1 || len(f.client.sent) != 0 || strings.Contains(result.Message, "实际收到") {
				t.Fatalf("toast test=%+v,%v values=%+v", result, err, f.toast.values)
			}
			if skipped && !strings.Contains(result.Message, "已跳过") {
				t.Fatalf("skip pretended to display: %+v", result)
			}
			f.request(t, "POST", path, "config", `{}`, 429)
		})
	}
}

func TestToastCoalescesBurstAndRecordsEveryAudit(t *testing.T) {
	f := newRuntimeFixture(t)
	f.files["notifiers.yaml"].Data = []byte("notifiers: [{id: test-channel, type: toast, batchWindow: 2s, soundCooldown: 60s}]\n")
	if err := f.opts.Config.(*config.Manager).Reload(); err != nil {
		t.Fatal(err)
	}
	client := &testToastClient{}
	q := policyQueue(t, f)
	q.toast = client
	ruleID := q.active.Rules[0].ID
	targetID := q.active.Rules[0].Target
	for i, id := range []string{"alert-1", "alert-2", "alert-3"} {
		a := rules.Alert{
			ID:              id,
			RuleID:          ruleID,
			CollectorID:     "fake-host",
			TargetID:        targetID,
			InstanceKey:     id,
			State:           rules.StateFiring,
			Severity:        "critical",
			StartedAt:       f.clock.Now().UnixMilli() + int64(i),
			NotificationAt:  f.clock.Now().UnixMilli() + int64(i),
			NotificationKey: "firing:" + id,
			Summary:         "web down " + id,
		}
		if err := f.db.SaveTransition(context.Background(), a, rules.Event{AlertID: id, TS: a.StartedAt, Kind: rules.StateFiring, Message: a.Summary}); err != nil {
			t.Fatal(err)
		}
		if err := q.Enqueue(context.Background(), a); err != nil {
			t.Fatal(err)
		}
	}
	close(q.jobs)
	if err := q.run(context.Background()); err != nil {
		t.Fatal(err)
	}
	got := client.snapshot()
	if len(got) != 1 || !strings.Contains(got[0].Title, "3 项服务异常") {
		t.Fatalf("expected 1 coalesced summary toast, got %+v", got)
	}
	for range 3 {
		attempt := receiveRuntime(t, f.db.attempts)
		if !attempt.OK || attempt.Skipped {
			t.Fatalf("expected OK audit row, got %+v", attempt)
		}
	}
}

func TestToastCancelsTransientFireAndResolveInSameBatch(t *testing.T) {
	f := newRuntimeFixture(t)
	f.files["notifiers.yaml"].Data = []byte("notifiers: [{id: test-channel, type: toast, batchWindow: 2s}]\n")
	if err := f.opts.Config.(*config.Manager).Reload(); err != nil {
		t.Fatal(err)
	}
	client := &testToastClient{}
	q := policyQueue(t, f)
	q.toast = client
	a := seedUnsent(t, f, true)
	firing := a
	firing.State, firing.NotificationAt, firing.NotificationKey = rules.StateFiring, a.StartedAt, "firing:1"
	resolved := a
	resolved.State, resolved.NotificationAt, resolved.NotificationKey = rules.StateResolved, a.ResolvedAt, "resolved:2"
	if err := q.Enqueue(context.Background(), firing); err != nil {
		t.Fatal(err)
	}
	if err := q.Enqueue(context.Background(), resolved); err != nil {
		t.Fatal(err)
	}
	close(q.jobs)
	if err := q.run(context.Background()); err != nil {
		t.Fatal(err)
	}
	if got := client.snapshot(); len(got) != 0 {
		t.Fatalf("expected transient fire+resolve to cancel out, got %+v", got)
	}
	for range 2 {
		attempt := receiveRuntime(t, f.db.attempts)
		if !attempt.Skipped {
			t.Fatalf("expected skipped audit row, got %+v", attempt)
		}
	}
}

func TestToastDisabledChannelAndReplaySkipsResolvedAlerts(t *testing.T) {
	f := newRuntimeFixture(t)
	f.files["notifiers.yaml"].Data = []byte("notifiers: [{id: test-channel, type: toast, enabled: false}]\n")
	if err := f.opts.Config.(*config.Manager).Reload(); err != nil {
		t.Fatal(err)
	}
	alert := seedUnsent(t, f, false)
	client := &testToastClient{}
	q := policyQueue(t, f)
	q.toast = client
	if err := q.Enqueue(context.Background(), alert); err != nil {
		t.Fatal(err)
	}
	close(q.jobs)
	if err := q.run(context.Background()); err != nil {
		t.Fatal(err)
	}
	if len(client.snapshot()) != 0 {
		t.Fatalf("disabled toast channel still showed popup")
	}
	attempt := receiveRuntime(t, f.db.attempts)
	if !attempt.Skipped || !strings.Contains(attempt.Error, "停用") {
		t.Fatalf("expected disabled skip audit, got %+v", attempt)
	}

	// Resolved alert must not replay to a desktop toast channel on restart.
	f2 := newRuntimeFixture(t)
	f2.files["notifiers.yaml"].Data = []byte("notifiers: [{id: test-channel, type: toast}]\n")
	if err := f2.opts.Config.(*config.Manager).Reload(); err != nil {
		t.Fatal(err)
	}
	_ = seedUnsent(t, f2, true)
	q2 := policyQueue(t, f2)
	q2.toast = &testToastClient{}
	if err := q2.replay(context.Background()); err != nil {
		t.Fatal(err)
	}
	if len(q2.jobs) != 0 {
		t.Fatalf("expected resolved alert to skip toast replay, got %d queued jobs", len(q2.jobs))
	}
}

func TestToastSoundCooldownSilencesRapidFiring(t *testing.T) {
	f := newRuntimeFixture(t)
	f.files["notifiers.yaml"].Data = []byte("notifiers: [{id: test-channel, type: toast, batchWindow: 0s, soundCooldown: 60s}]\n")
	if err := f.opts.Config.(*config.Manager).Reload(); err != nil {
		t.Fatal(err)
	}
	client := &testToastClient{}
	q := policyQueue(t, f)
	q.toast = client
	done := make(chan error, 1)
	go func() { done <- q.run(context.Background()) }()

	ruleID := q.active.Rules[0].ID
	targetID := q.active.Rules[0].Target
	send := func(id string) {
		now := f.clock.Now().UnixMilli()
		a := rules.Alert{ID: id, RuleID: ruleID, CollectorID: "fake-host", TargetID: targetID, InstanceKey: id, State: rules.StateFiring, Severity: "critical", StartedAt: now, NotificationAt: now, NotificationKey: "firing:" + id, Summary: "down"}
		if err := f.db.SaveTransition(context.Background(), a, rules.Event{AlertID: id, TS: now, Kind: rules.StateFiring, Message: a.Summary}); err != nil {
			t.Fatal(err)
		}
		if err := q.Enqueue(context.Background(), a); err != nil {
			t.Fatal(err)
		}
		_ = receiveRuntime(t, f.db.attempts)
	}
	send("c-1")
	f.clock.millis.Add((15 * time.Second).Milliseconds())
	send("c-2")
	f.clock.millis.Add((61 * time.Second).Milliseconds())
	send("c-3")
	close(q.jobs)
	if err := <-done; err != nil {
		t.Fatal(err)
	}
	got := client.snapshot()
	if len(got) != 3 || got[0].Silent || !got[1].Silent || got[2].Silent {
		t.Fatalf("expected sound pattern [audible, silent, audible], got %+v", got)
	}
}
