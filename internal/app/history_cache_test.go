// Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor

package app

import (
	"context"
	"reflect"
	"testing"
	"time"

	"github.com/LFenX/lg-monitor/internal/collector"
	"github.com/LFenX/lg-monitor/internal/pipeline"
)

type trackingSQL struct {
	SQLSource
	calls    int
	lastFrom int64
	lastTo   int64
}

func (t *trackingSQL) VisitMonitorSamples(ctx context.Context, source string, ids []string, from, until int64, visit func(string, string, int64, string)) error {
	t.calls++
	t.lastFrom = from
	t.lastTo = until
	return t.SQLSource.VisitMonitorSamples(ctx, source, ids, from, until, visit)
}

func TestHistoryIncrementalMatchesFullScanAndHandlesBackfill(t *testing.T) {
	f := newAPIFixture(t)
	ctx := context.Background()
	f.files.MapFS["targets.yaml"].Data = []byte("targets:\n  - id: web\n    match: {process: fake.exe}\n  - id: site\n    match: {process: lgmon.exe}\n    probes: [{type: http, url: 'https://fake.invalid', interval: 15s, timeout: 2s}]\n")
	if err := f.manager.Reload(); err != nil {
		t.Fatal(err)
	}

	tracker := &trackingSQL{SQLSource: f.backend.options.SQL}
	f.backend.options.SQL = tracker

	seq := uint64(0)
	writeStatus := func(ts int64, state string) {
		seq++
		if err := f.db.Write(ctx, pipeline.Message{
			CollectorID:  "fake-host",
			Seq:          seq,
			TS:           ts,
			Kind:         pipeline.KindTargetStatus,
			TargetStatus: &pipeline.TargetStatus{TargetID: "web", State: state, Process: collector.ProcessFound},
		}); err != nil {
			t.Fatal(err)
		}
	}
	writeProbe := func(ts int64, ok bool, latency int64) {
		seq++
		if err := f.db.Write(ctx, pipeline.Message{
			CollectorID: "fake-host",
			Seq:         seq,
			TS:          ts,
			Kind:        pipeline.KindProbeResult,
			ProbeResult: &pipeline.ProbeResult{TargetID: "site", Probe: 0, OK: ok, LatencyMS: latency, Type: "http"},
		}); err != nil {
			t.Fatal(err)
		}
	}

	// Seed 2 hours of samples including one confirmed outage and one short unconfirmed blip.
	for off := -2 * time.Hour; off <= 0; off += 15 * time.Second {
		ts := f.now.Add(off).UnixMilli()
		state := "up"
		if (off >= -70*time.Minute && off <= -67*time.Minute) || (off >= -15*time.Minute && off <= -14*time.Minute-30*time.Second) {
			state = "down"
		}
		writeStatus(ts, state)
		writeProbe(ts, state == "up", 42)
	}
	if err := f.db.Flush(ctx); err != nil {
		t.Fatal(err)
	}

	cfg := f.manager.Snapshot()
	// 1. Initial seed scans full 24h+ window.
	if _, err := f.backend.history(ctx, cfg, false); err != nil {
		t.Fatal(err)
	}
	if tracker.calls == 0 {
		t.Fatal("expected initial seed scan")
	}

	// 2. Advance past historyTTL and append 30s of new samples: incremental scan must only touch recent seconds.
	prevNow := f.now
	f.now = f.now.Add(historyTTL + 5*time.Second)
	for off := 15 * time.Second; off <= 35*time.Second; off += 15 * time.Second {
		ts := prevNow.Add(off).UnixMilli()
		writeStatus(ts, "up")
		writeProbe(ts, true, 50)
	}
	if err := f.db.Flush(ctx); err != nil {
		t.Fatal(err)
	}

	incResult, err := f.backend.history(ctx, cfg, false)
	if err != nil {
		t.Fatal(err)
	}
	if span := tracker.lastTo - tracker.lastFrom; span > int64(2*time.Minute/time.Millisecond) {
		t.Fatalf("incremental scan window too wide: %dms (expected <= 120000ms)", span)
	}

	// Compare incremental result bit-for-bit against a fresh full 24h scan.
	f.backend.agent.historyData = nil
	f.backend.agent.history = nil
	fullResult, err := f.backend.history(ctx, cfg, false)
	if err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(incResult, fullResult) {
		t.Fatalf("incremental history diverged from full scan:\ninc=%+v\nfull=%+v", incResult, fullResult)
	}

	// 3. Backfill a late failure from 40 minutes earlier and verify HealthWriteWatermark triggers catch-up.
	f.now = f.now.Add(historyTTL + 5*time.Second)
	for off := -40 * time.Minute; off <= -38*time.Minute; off += 15 * time.Second {
		ts := prevNow.Add(off).UnixMilli()
		writeStatus(ts, "down")
	}
	if err := f.db.Flush(ctx); err != nil {
		t.Fatal(err)
	}
	afterBackfill, err := f.backend.history(ctx, cfg, false)
	if err != nil {
		t.Fatal(err)
	}
	f.backend.agent.historyData = nil
	f.backend.agent.history = nil
	fullAfterBackfill, err := f.backend.history(ctx, cfg, false)
	if err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(afterBackfill, fullAfterBackfill) {
		t.Fatalf("post-backfill incremental history diverged from full scan:\ninc=%+v\nfull=%+v", afterBackfill, fullAfterBackfill)
	}
}
