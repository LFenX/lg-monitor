// Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor

package app

import (
	"context"
	"io"
	"log/slog"
	"slices"
	"sync/atomic"
	"testing"
	"time"

	"github.com/LFenX/lg-monitor/internal/api"
	"github.com/LFenX/lg-monitor/internal/collector"
	"github.com/LFenX/lg-monitor/internal/config"
	"github.com/LFenX/lg-monitor/internal/pipeline"
	"github.com/LFenX/lg-monitor/internal/store"
)

func TestMonitorPauseResumeSingleSubServiceAndCascadeChildren(t *testing.T) {
	f := newAPIFixture(t)
	events := &recordedLiveEvents{}
	f.backend.options.Events = events
	f.backend.options.Metrics = f.view
	f.samples(t)

	// Remove default multi-host "web" monitor so board summary reflects only our fake-host hierarchy.
	f.request(t, "DELETE", "/api/v1/monitors/web", "config", "", 200)

	// Build a 3-level hierarchy on the main board: site -> tunnel -> deep, plus independent sibling api.
	f.request(t, "POST", "/api/v1/monitors", "config", `{"name":"虚构站点","id":"site","port":3000,"collector":"fake-host"}`, 200)
	f.request(t, "POST", "/api/v1/monitors", "config", `{"name":"虚构隧道","id":"tunnel","service":"fake-tunnel","parent":"site","collector":"fake-host"}`, 200)
	f.request(t, "POST", "/api/v1/monitors", "config", `{"name":"虚构深层","id":"deep","process":"fake-deep.exe","parent":"tunnel","collector":"fake-host"}`, 200)
	f.request(t, "POST", "/api/v1/monitors", "config", `{"name":"虚构接口","id":"api","port":4000,"collector":"fake-host"}`, 200)

	f.status(t, 41, "site", "up", 2*time.Second)
	f.status(t, 42, "tunnel", "down", 2*time.Second)
	f.status(t, 43, "deep", "up", 2*time.Second)
	f.status(t, 44, "api", "up", 2*time.Second)
	if err := f.db.Flush(context.Background()); err != nil {
		t.Fatal(err)
	}

	// Read scope cannot pause a monitor.
	f.request(t, "PUT", "/api/v1/monitors/tunnel", "read", `{"paused":true}`, 403)

	// 1. Pause ONLY a single sub-service (tunnel): parent, sibling, and grandchild stay active.
	pausedTunnel := decodeAs[api.Monitor](t, f.request(t, "PUT", "/api/v1/monitors/tunnel", "config", `{"paused":true}`, 200).Body.Bytes())
	if !pausedTunnel.Paused || pausedTunnel.State != "paused" || pausedTunnel.Overall != "paused" || pausedTunnel.Firing != 0 {
		t.Fatalf("paused tunnel = %+v", pausedTunnel)
	}
	if len(pausedTunnel.Hosts) != 1 || pausedTunnel.Hosts[0].State != "paused" || pausedTunnel.Hosts[0].Reason != "监控已暂停" {
		t.Fatalf("paused tunnel hosts = %+v", pausedTunnel.Hosts)
	}
	if !slices.Contains(events.names, "target") {
		t.Fatalf("expected live SSE target event on pause, got %v", events.names)
	}

	// Board summary counts tunnel as paused (not down/unknown) and keeps board healthy.
	view := decodeAs[api.BoardView](t, f.request(t, "GET", "/api/v1/boards/main", "read", "", 200).Body.Bytes())
	if view.Summary.Down != 0 || view.Summary.Paused != 1 || view.Summary.State != "up" {
		t.Fatalf("board summary after pausing down child = %+v", view.Summary)
	}
	byID := map[string]api.Monitor{}
	for _, item := range view.Items {
		byID[item.ID] = item
	}
	if byID["site"].Paused || byID["deep"].Paused || !byID["tunnel"].Paused || byID["api"].Paused {
		t.Fatalf("unexpected pause flags: site=%v tunnel=%v deep=%v api=%v", byID["site"].Paused, byID["tunnel"].Paused, byID["deep"].Paused, byID["api"].Paused)
	}

	// Target list reports paused state cleanly, and metric exports omit paused targets.
	targets := decodeAs[[]store.TargetRecord](t, f.request(t, "GET", "/api/v1/targets", "read", "", 200).Body.Bytes())
	foundPausedTarget := false
	for _, item := range targets {
		if item.TargetID == "tunnel" {
			foundPausedTarget = true
			if item.State != "paused" {
				t.Fatalf("GET /targets tunnel = %+v", item)
			}
		}
	}
	if !foundPausedTarget {
		t.Fatal("tunnel missing from GET /targets")
	}
	exported := decodeAs[store.ExportMetricSnapshot](t, f.request(t, "GET", "/api/v1/exports/metrics", "read", "", 200).Body.Bytes())
	for _, family := range exported.Families {
		for _, point := range family.Points {
			if point.Labels["target_id"] == "tunnel" {
				t.Fatalf("metric export leaked paused target: %s %+v", family.Name, point)
			}
		}
	}

	// Service detail keeps history & rules while reporting paused state.
	detail := decodeAs[api.MonitorDetail](t, f.request(t, "GET", "/api/v1/monitors/tunnel", "read", "", 200).Body.Bytes())
	if !detail.Monitor.Paused || detail.Monitor.State != "paused" || len(detail.Rules) == 0 {
		t.Fatalf("detail for paused tunnel = %+v", detail)
	}

	// 2. Pause parent ONLY (without children=true): deep stays active.
	f.request(t, "PUT", "/api/v1/monitors/site", "config", `{"paused":true}`, 200)
	if cfgTargets := targetIndex(f.manager.Snapshot()); !cfgTargets["site"].Paused || cfgTargets["deep"].Paused {
		t.Fatalf("parent-only pause mutated deep: site=%v deep=%v", cfgTargets["site"].Paused, cfgTargets["deep"].Paused)
	}

	// Updating an existing monitor via POST /monitors preserves its Paused state.
	updatedSite := decodeAs[api.MonitorResult](t, f.request(t, "POST", "/api/v1/monitors", "config", `{"name":"虚构站点改名","id":"site","port":3000,"collector":"fake-host"}`, 200).Body.Bytes())
	if !updatedSite.Monitor.Paused || updatedSite.Monitor.State != "paused" {
		t.Fatalf("add_monitor update lost paused flag: %+v", updatedSite.Monitor)
	}

	// 3. Pause parent WITH children=true: site, tunnel, and deep all become paused.
	f.request(t, "PUT", "/api/v1/monitors/site", "config", `{"paused":true,"children":true}`, 200)
	if cfgTargets := targetIndex(f.manager.Snapshot()); !cfgTargets["site"].Paused || !cfgTargets["tunnel"].Paused || !cfgTargets["deep"].Paused || cfgTargets["api"].Paused {
		t.Fatalf("cascade pause mismatch: %+v", cfgTargets)
	}

	// 4. Resume parent WITH children=true: site, tunnel, and deep all resume.
	resumedSite := decodeAs[api.Monitor](t, f.request(t, "PUT", "/api/v1/monitors/site", "config", `{"paused":false,"children":true}`, 200).Body.Bytes())
	if resumedSite.Paused || resumedSite.State == "paused" {
		t.Fatalf("resumed site still paused: %+v", resumedSite)
	}
	if cfgTargets := targetIndex(f.manager.Snapshot()); cfgTargets["site"].Paused || cfgTargets["tunnel"].Paused || cfgTargets["deep"].Paused {
		t.Fatalf("cascade resume left paused flags: site=%v tunnel=%v deep=%v", cfgTargets["site"].Paused, cfgTargets["tunnel"].Paused, cfgTargets["deep"].Paused)
	}
}

func TestBoardSummaryIsPausedWhenAllServicesPaused(t *testing.T) {
	u := 99.5
	items := []api.Monitor{
		{ID: "a", State: "paused", Paused: true, Depth: 0, Uptime: &u},
		{ID: "b", State: "paused", Paused: true, Depth: 1, Uptime: &u},
	}
	summary := summarize(items)
	if summary.State != "paused" || summary.Paused != 2 || summary.Up != 0 || summary.Down != 0 || summary.Unknown != 0 || summary.Uptime != nil {
		t.Fatalf("all-paused summary = %+v", summary)
	}
}

func TestTaskWatchesAndJobMonitorRespectPaused(t *testing.T) {
	cfg := &config.Config{
		Targets: []config.Target{
			{ID: "task-active", Task: `\Apps\Active`, Collector: "c1"},
			{ID: "task-paused", Task: `\Apps\Paused`, Collector: "c1", Paused: true},
		},
	}
	watches := TaskWatches(cfg)
	if len(watches) != 1 || watches[0].Target != "task-active" {
		t.Fatalf("TaskWatches = %+v", watches)
	}

	// A paused batch job reports paused state and clears any missed-schedule issue.
	f := newAPIFixture(t)
	f.samples(t)
	f.request(t, "PUT", "/api/v1/jobs/nightly", "config", `{"name":"每日任务","schedule":{"at":"00:01","from":"2026-01-01"}}`, 200)
	pausedJob := decodeAs[api.Monitor](t, f.request(t, "PUT", "/api/v1/monitors/nightly", "config", `{"paused":true}`, 200).Body.Bytes())
	if !pausedJob.Paused || pausedJob.State != "paused" || pausedJob.Overall != "paused" || pausedJob.Issue != "" {
		t.Fatalf("paused job monitor = %+v", pausedJob)
	}
}

func TestCollectorSkipsPausedTargetsAndResumesFresh(t *testing.T) {
	initialYAML := `targets:
  - id: keep
    match: { process: keep.exe }
  - id: toggle
    match: { process: toggle.exe }
    probes:
      - type: tcp
        address: 127.0.0.1:18080
        interval: 2s
        timeout: 1s
`
	f := newFixture(t, initialYAML)
	var toggleProbes atomic.Int32
	f.options.Probes = executorFunc(func(_ context.Context, target string, index int, _ config.Probe) collector.ProbeResult {
		if target == "toggle" {
			toggleProbes.Add(1)
		}
		return collector.ProbeResult{TargetID: target, Probe: index, OK: true, TS: f.clock.Now().UnixMilli()}
	})
	cancel, done := startCollector(t, f.options)
	defer func() {
		cancel()
		<-done
	}()

	// Initial cycle emits both keep and toggle, and starts toggle's probe ticker.
	receive(t, f.clock.created) // main collection ticker
	req := receive(t, f.processes.requests)
	req.reply <- snapshotReply{rows: []collector.Process{{PID: 1, CreatedAt: 1, Name: "keep.exe"}, {PID: 2, CreatedAt: 1, Name: "toggle.exe"}}}
	seen := map[string]bool{}
	deadline := time.After(3 * time.Second)
	for len(seen) < 2 {
		select {
		case msg := <-readChannel(f.channel):
			if msg.TargetStatus != nil {
				seen[msg.TargetStatus.TargetID] = true
			}
		case <-deadline:
			t.Fatalf("timed out waiting for initial targets, saw %v", seen)
		}
	}
	probeTicker := receive(t, f.clock.created)

	// Pause toggle: collector reloads, emits full snapshot without toggle, and stops probing toggle.
	pausedYAML := `targets:
  - id: keep
    match: { process: keep.exe }
  - id: toggle
    paused: true
    match: { process: toggle.exe }
    probes:
      - type: tcp
        address: 127.0.0.1:18080
        interval: 2s
        timeout: 1s
`
	f.files["targets.yaml"].Data = []byte(pausedYAML)
	if err := f.manager.Reload(); err != nil {
		t.Fatal(err)
	}
	req = receive(t, f.processes.requests)
	req.reply <- snapshotReply{rows: []collector.Process{{PID: 1, CreatedAt: 1, Name: "keep.exe"}}}
	// Drain the forced post-reload message for keep; verify toggle never appears.
	gotKeepAfterPause := false
	for !gotKeepAfterPause {
		select {
		case msg := <-readChannel(f.channel):
			if msg.TargetStatus != nil && msg.TargetStatus.TargetID == "toggle" {
				t.Fatalf("unexpected TargetStatus for paused toggle: %+v", msg.TargetStatus)
			}
			if msg.TargetStatus != nil && msg.TargetStatus.TargetID == "keep" && msg.TargetStatus.Full {
				gotKeepAfterPause = true
			}
		case <-time.After(3 * time.Second):
			t.Fatal("timed out waiting for post-pause reload collect")
		}
	}
	if !probeTicker.stopped.Load() {
		t.Fatal("toggle probe ticker was not stopped when target paused")
	}
	probesBeforeDrain := toggleProbes.Load()
	drainChannel(f.channel)
	if toggleProbes.Load() != probesBeforeDrain {
		t.Fatalf("paused toggle executed probes after stop: %d -> %d", probesBeforeDrain, toggleProbes.Load())
	}

	// Resume toggle: collector reloads, restarts its probe, and immediately emits fresh TargetStatus for toggle.
	f.files["targets.yaml"].Data = []byte(initialYAML)
	if err := f.manager.Reload(); err != nil {
		t.Fatal(err)
	}
	req = receive(t, f.processes.requests)
	req.reply <- snapshotReply{rows: []collector.Process{{PID: 1, CreatedAt: 1, Name: "keep.exe"}, {PID: 2, CreatedAt: 1, Name: "toggle.exe"}}}
	resumedSeen := false
	for !resumedSeen {
		select {
		case msg := <-readChannel(f.channel):
			if msg.TargetStatus != nil && msg.TargetStatus.TargetID == "toggle" && msg.TargetStatus.State == collector.StateUp {
				resumedSeen = true
			}
		case <-time.After(3 * time.Second):
			t.Fatal("timed out waiting for resumed toggle status")
		}
	}
	resumedProbeTicker := receive(t, f.clock.created)
	if resumedProbeTicker.stopped.Load() {
		t.Fatal("resumed toggle probe ticker should be running")
	}
}

func readChannel(ch *pipeline.Channel) <-chan pipeline.Message {
	out := make(chan pipeline.Message, 1)
	go func() {
		if msg, err := ch.Read(context.Background()); err == nil {
			out <- msg
		}
	}()
	return out
}

func drainChannel(ch *pipeline.Channel) {
	for {
		ctx, cancel := context.WithTimeout(context.Background(), 50*time.Millisecond)
		_, err := ch.Read(ctx)
		cancel()
		if err != nil {
			return
		}
	}
}

func TestNotificationDeliverySuppressesPausedTarget(t *testing.T) {
	f := newRuntimeFixture(t)
	close(f.client.release)
	alert := seedUnsent(t, f, false)
	q := policyQueue(t, f)
	if err := q.Enqueue(context.Background(), alert); err != nil {
		t.Fatal(err)
	}
	// Pause target before delivery runs (simulating in-flight / retry / pause-recovery).
	updated := f.opts.Config.Snapshot()
	updated.Targets[0].Paused = true
	q.setConfig(updated)
	close(q.jobs)
	if err := q.run(context.Background()); err != nil {
		t.Fatal(err)
	}
	if len(f.client.wire) != 0 || len(f.db.attempts) != 0 {
		t.Fatalf("notification sent for paused target: wire=%d attempts=%d", len(f.client.wire), len(f.db.attempts))
	}
}

func TestAPIEventsSyncConfigClearsPausedCacheAndPublishesTargetEvent(t *testing.T) {
	recorder := &recordedLiveEvents{}
	changes := 0
	observer := newAPIEvents(recorder, slog.New(slog.NewTextHandler(io.Discard, nil)))
	observer.SetOnChange(func() { changes++ })

	activeCfg := &config.Config{Targets: []config.Target{{ID: "web"}}}
	pausedCfg := &config.Config{Targets: []config.Target{{ID: "web", Paused: true}}}
	observer.SyncConfig(activeCfg)
	if len(recorder.names) != 0 || changes != 0 {
		t.Fatalf("initial SyncConfig should not broadcast: %v %d", recorder.names, changes)
	}

	sample := pipeline.Message{
		CollectorID:  "c1",
		Kind:         pipeline.KindTargetStatus,
		TargetStatus: &pipeline.TargetStatus{TargetID: "web", State: "up", Reason: "ok"},
	}
	observer.Sample(sample)
	observer.Sample(sample) // duplicate suppressed
	if countNames(recorder.names, "target") != 1 {
		t.Fatalf("expected 1 target event before pause, got %v", recorder.names)
	}

	// Pausing publishes a target event and wipes cached state for web.
	observer.SyncConfig(pausedCfg)
	if countNames(recorder.names, "target") != 2 {
		t.Fatalf("expected target event on pause, got %v", recorder.names)
	}
	// Late in-flight samples arriving while paused must not broadcast or re-populate cache.
	observer.Sample(sample)
	if countNames(recorder.names, "target") != 2 {
		t.Fatalf("late in-flight sample while paused emitted target event: %v", recorder.names)
	}

	// Resuming publishes a target event, and the next identical up sample publishes again (not suppressed).
	observer.SyncConfig(activeCfg)
	observer.Sample(sample)
	if countNames(recorder.names, "target") != 4 {
		t.Fatalf("expected target events on resume and fresh sample, got %v", recorder.names)
	}
}

func countNames(items []string, want string) int {
	n := 0
	for _, item := range items {
		if item == want {
			n++
		}
	}
	return n
}
