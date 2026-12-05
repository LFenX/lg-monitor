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

func TestOfflineWaitsFullConfirmationAfterMonitorRestartWithStaleLastSeen(t *testing.T) {
	f := newFixture(t, "0s", "process_absent", 0)
	f.now = time.Unix(1_700_000_000, 0).UTC()
	f.cfg.Targets, f.cfg.Rules = nil, nil
	staleLastSeen := f.now.Add(-2 * time.Hour).UnixMilli()
	source := &fakePresence{items: []CollectorPresence{{ID: "paired", Hostname: "restart-host", LastSeen: staleLastSeen, Connected: false}}}
	opts := f.options()
	opts.Collectors = source
	engine, err := New(context.Background(), opts)
	if err != nil {
		t.Fatal(err)
	}
	f.engine = engine

	f.evaluate(t, time.Second)
	noNotification(t, f.notifications)
	f.evaluate(t, 28*time.Second)
	noNotification(t, f.notifications)
	f.evaluate(t, time.Second)
	alert := takeAlert(t, f.notifications, StateFiring)
	if alert.StartedAt != staleLastSeen {
		t.Fatalf("expected original stale LastSeen %d, got %d", staleLastSeen, alert.StartedAt)
	}
}

func TestUnrelatedFreshMetricDoesNotReleaseStaleBackfillTargetFailure(t *testing.T) {
	f := newFixture(t, "0s", "process_absent", 0)
	// Late pre-disconnect outage arrives in backfill.
	backfillStatus(t, f, "host-test", f.now.Add(-5*time.Minute), true)
	noNotification(t, f.notifications)
	// Unrelated fresh system metrics tick arrives first after reconnect.
	f.seq++
	if err := f.engine.Handle(context.Background(), pipeline.Message{
		CollectorID:   "host-test",
		Seq:           f.seq,
		TS:            f.now.UnixMilli(),
		Kind:          pipeline.KindSystemMetrics,
		SystemMetrics: &collector.SystemMetrics{CPUPercent: 12},
	}); err != nil {
		t.Fatal(err)
	}
	noNotification(t, f.notifications)
	// Now the target's own fresh healthy status arrives -> zero false-positive alert!
	backfillStatus(t, f, "host-test", f.now, false)
	noNotification(t, f.notifications)
}

func TestProbeFailedSuppressedWhenProcessAbsentRuleCoversTarget(t *testing.T) {
	target := config.Target{
		ID:     "web",
		Name:   "Web",
		Match:  config.Match{Process: "node.exe"},
		Probes: []config.Probe{{Type: "http", URL: "http://127.0.0.1:3000/"}},
	}
	sendDown := func(rulesList []config.Rule) []string {
		cfg := &config.Config{Targets: []config.Target{target}, Rules: rulesList}
		repo := &memoryRepository{alerts: make(map[string]Alert)}
		q := &notificationQueue{alerts: make(chan Alert, 10)}
		now := time.UnixMilli(10000)
		eng, err := New(context.Background(), Options{Config: cfg, Repository: repo, Notifications: q, Now: func() time.Time { return now }})
		if err != nil {
			t.Fatal(err)
		}
		if err := eng.Handle(context.Background(), pipeline.Message{
			CollectorID: "host", Seq: 1, TS: 10000, Kind: pipeline.KindTargetStatus,
			TargetStatus: &pipeline.TargetStatus{TargetID: "web", State: collector.StateDown, Process: collector.ProcessMissing},
		}); err != nil {
			t.Fatal(err)
		}
		if err := eng.Handle(context.Background(), pipeline.Message{
			CollectorID: "host", Seq: 2, TS: 10000, Kind: pipeline.KindProbeResult,
			ProbeResult: &pipeline.ProbeResult{TargetID: "web", Probe: 0, OK: false, Error: "connection refused"},
		}); err != nil {
			t.Fatal(err)
		}
		var fired []string
		for _, a := range repo.alerts {
			if a.State == StateFiring {
				fired = append(fired, a.RuleID)
			}
		}
		return fired
	}
	both := sendDown([]config.Rule{
		{ID: "proc-down", Target: "web", Type: "process_absent", Severity: "critical"},
		{ID: "http-down", Target: "web", Type: "probe_failed", Severity: "warning"},
	})
	if len(both) != 1 || both[0] != "proc-down" {
		t.Fatalf("expected only proc-down to fire, got %v", both)
	}
	probeOnly := sendDown([]config.Rule{
		{ID: "http-down", Target: "web", Type: "probe_failed", Severity: "warning"},
	})
	if len(probeOnly) != 1 || probeOnly[0] != "http-down" {
		t.Fatalf("expected http-down to fire when alone, got %v", probeOnly)
	}
}
