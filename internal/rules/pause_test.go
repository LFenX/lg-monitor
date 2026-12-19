// Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor

package rules

import (
	"context"
	"testing"
	"time"

	"github.com/LFenX/lg-monitor/internal/collector"
	"github.com/LFenX/lg-monitor/internal/config"
	"github.com/LFenX/lg-monitor/internal/pipeline"
)

func TestPausedTargetClosesFiringWithoutNotificationAndCancelsPending(t *testing.T) {
	f := newFixture(t, "10s", "process_absent", 0)
	f.cfg.Targets = append(f.cfg.Targets,
		config.Target{ID: "pending-svc", Name: "Pending", Match: config.Match{Process: "pending.exe"}},
		config.Target{ID: "active-svc", Name: "Active", Match: config.Match{Process: "active.exe"}},
	)
	f.cfg.Rules = append(f.cfg.Rules,
		config.Rule{ID: "pending-down", Type: "process_absent", Target: "pending-svc", For: "1m", Severity: "warning"},
		config.Rule{ID: "active-down", Type: "process_absent", Target: "active-svc", For: "0s", Severity: "warning"},
	)
	if err := f.engine.UpdateConfig(f.cfg); err != nil {
		t.Fatal(err)
	}

	// Target 0 fires after 10s; target 1 enters pending (needs 1m).
	f.status(t, collector.StateDown)
	if err := f.engine.Handle(context.Background(), pipeline.Message{
		CollectorID:  "fake-collector",
		Seq:          99,
		TS:           f.now.UnixMilli(),
		Kind:         pipeline.KindTargetStatus,
		TargetStatus: &pipeline.TargetStatus{TargetID: "pending-svc", State: collector.StateDown, Process: collector.ProcessMissing},
	}); err != nil {
		t.Fatal(err)
	}
	f.evaluate(t, 15*time.Second)
	firing := takeAlert(t, f.notifications, StateFiring)
	if firing.TargetID != "web" {
		t.Fatalf("unexpected firing alert: %+v", firing)
	}

	// Pause both target 0 (firing) and target 1 (pending).
	f.now = f.now.Add(2 * time.Second)
	f.cfg.Targets[0].Paused = true
	f.cfg.Targets[1].Paused = true
	if err := f.engine.UpdateConfig(f.cfg); err != nil {
		t.Fatal(err)
	}

	closed := f.repository.alerts[firing.ID]
	lastEvent := f.repository.events[len(f.repository.events)-1]
	if closed.State != StateResolved || closed.Summary != pausedClosedMessage || lastEvent.Kind != "closed" || lastEvent.Message != pausedClosedMessage {
		t.Fatalf("pausing firing target did not close cleanly: alert=%+v event=%+v", closed, lastEvent)
	}
	noNotification(t, f.notifications)

	// Advancing past pending-svc's 1m hold must NOT fire while paused.
	f.evaluate(t, 2*time.Minute)
	noNotification(t, f.notifications)

	// Unpaused sibling target still evaluates and fires normally.
	if err := f.engine.Handle(context.Background(), pipeline.Message{
		CollectorID:  "fake-collector",
		Seq:          100,
		TS:           f.now.UnixMilli(),
		Kind:         pipeline.KindTargetStatus,
		TargetStatus: &pipeline.TargetStatus{TargetID: "active-svc", State: collector.StateDown, Process: collector.ProcessMissing},
	}); err != nil {
		t.Fatal(err)
	}
	activeAlert := takeAlert(t, f.notifications, StateFiring)
	if activeAlert.TargetID != "active-svc" {
		t.Fatalf("active sibling did not fire: %+v", activeAlert)
	}
}

func TestPausedTargetIgnoresInFlightSamplesAndClearsStaleStateOnResume(t *testing.T) {
	f := newFixture(t, "0s", "process_absent", 0)
	f.status(t, collector.StateDown)
	first := takeAlert(t, f.notifications, StateFiring)

	// Pause target: firing alert closes and cached target state is cleared.
	f.cfg.Targets[0].Paused = true
	if err := f.engine.UpdateConfig(f.cfg); err != nil {
		t.Fatal(err)
	}
	if f.repository.alerts[first.ID].State != StateResolved {
		t.Fatalf("expected closed alert: %+v", f.repository.alerts[first.ID])
	}
	noNotification(t, f.notifications)

	// Late in-flight down samples arriving while paused must be dropped.
	f.status(t, collector.StateDown)
	f.evaluate(t, time.Minute)
	noNotification(t, f.notifications)

	// Resume without sending any new sample yet: stale pre-pause down state must NOT fire.
	f.cfg.Targets[0].Paused = false
	if err := f.engine.UpdateConfig(f.cfg); err != nil {
		t.Fatal(err)
	}
	f.evaluate(t, time.Minute)
	noNotification(t, f.notifications)

	// A genuine fresh down sample after resume fires a brand-new incident.
	f.status(t, collector.StateDown)
	second := takeAlert(t, f.notifications, StateFiring)
	if second.ID == first.ID {
		t.Fatalf("resumed incident reused old ID %s", first.ID)
	}
}

func TestRestartClosesFiringAlertsForPausedTarget(t *testing.T) {
	f := newFixture(t, "0s", "process_absent", 0)
	f.status(t, collector.StateDown)
	alert := takeAlert(t, f.notifications, StateFiring)

	f.cfg.Targets[0].Paused = true
	f.now = f.now.Add(2 * time.Second)
	queue := &notificationQueue{alerts: make(chan Alert, 10)}
	opts := f.options()
	opts.Notifications = queue
	restarted, err := New(context.Background(), opts)
	if err != nil {
		t.Fatal(err)
	}
	got := f.repository.alerts[alert.ID]
	lastEvent := f.repository.events[len(f.repository.events)-1]
	if got.State != StateResolved || got.Summary != pausedClosedMessage || lastEvent.Kind != "closed" || lastEvent.Message != pausedClosedMessage || len(restarted.Snapshot()) != 0 {
		t.Fatalf("restart did not close paused target alert: %+v %+v", got, lastEvent)
	}
	noNotification(t, queue)
}

func TestReplayStillEvaluatesHistoricalDataWhileTargetPaused(t *testing.T) {
	messages := []pipeline.Message{replayStatus(0, true), replayStatus(2000, false), replayStatus(9000, true)}
	source := replaySourceFunc(func(context.Context, config.Rule, int64, int64) (ReplayData, error) {
		return ReplayData{Messages: messages}, nil
	})
	cfg := &config.Config{
		Targets: []config.Target{{ID: "web", Match: config.Match{Process: "fake.exe"}, Paused: true}},
		Rules:   []config.Rule{{ID: "down", Type: "process_absent", Target: "web", For: "3s"}},
	}
	result, err := Replay(context.Background(), ReplayOptions{
		Config: cfg,
		Rule:   cfg.Rules[0],
		Since:  time.UnixMilli(1000),
		Until:  time.UnixMilli(12000),
		Source: source,
	})
	if err != nil || len(result.Events) != 2 || result.Events[0].State != StateFiring || result.Events[1].State != StateResolved {
		t.Fatalf("replay on paused target failed: %+v %v", result, err)
	}
	if !cfg.Targets[0].Paused {
		t.Fatal("replay mutated caller's target paused flag")
	}
}
