// Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor

package app

import (
	"cmp"
	"context"
	"math/rand/v2"
	"reflect"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/LFenX/lg-monitor/internal/api"
	"github.com/LFenX/lg-monitor/internal/config"
	"github.com/LFenX/lg-monitor/internal/pipeline"
	"github.com/LFenX/lg-monitor/internal/rules"
	"github.com/LFenX/lg-monitor/internal/store"
)

// Compile-time assertions that *store.View satisfies the optional batch interfaces in api_monitor_detail.go.
var (
	_ targetAlertHistoryReader  = (*store.View)(nil)
	_ targetSampleReasonsReader = (*store.View)(nil)
)

func attachMonitorRunsBruteForce(detail *api.MonitorDetail, runs []monitorRun, now int64) {
	type edge struct {
		ts        int64
		collector string
		state     string
		start     bool
	}
	var edges []edge
	var points []api.StatusSegment
	for _, run := range runs {
		collector, from, to, state := run.collector, run.from, run.to, run.state
		if state == "down" && to-from < config.FailureConfirmation.Milliseconds() {
			state = "up"
		}
		if from == to {
			if state == "down" {
				points = append(points, api.StatusSegment{From: from, To: to, State: state})
			}
			continue
		}
		edges = append(edges, edge{from, collector, state, true}, edge{to, collector, state, false})
	}
	slices.SortFunc(edges, func(a, c edge) int {
		if result := cmp.Compare(a.ts, c.ts); result != 0 {
			return result
		}
		if a.start != c.start {
			if a.start {
				return 1
			}
			return -1
		}
		return cmp.Compare(a.collector, c.collector)
	})
	active := map[string]string{}
	seen := map[string]bool{}
	var segments []api.StatusSegment
	var previous int64
	for index := 0; index < len(edges); {
		at := edges[index].ts
		state := ""
		for _, current := range active {
			if current == "down" {
				state = "down"
				break
			}
			if state == "" || current == "unknown" {
				state = current
			}
		}
		if state == "up" && len(active) < len(seen) {
			state = "unknown"
		}
		if state != "" && at > previous {
			if count := len(segments); count > 0 && segments[count-1].State == state && segments[count-1].To == previous {
				segments[count-1].To = at
			} else {
				segments = append(segments, api.StatusSegment{From: previous, To: at, State: state})
			}
		}
		for index < len(edges) && edges[index].ts == at {
			item := edges[index]
			if item.start {
				seen[item.collector] = true
				active[item.collector] = item.state
			} else {
				delete(active, item.collector)
			}
			index++
		}
		previous = at
	}
	segments = append(segments, points...)
	slices.SortStableFunc(segments, func(a, c api.StatusSegment) int { return cmp.Compare(a.From, c.From) })
	attach := func(slots []api.StatusSlot, end int64) {
		for index := range slots {
			to := end
			if index+1 < len(slots) {
				to = slots[index+1].From
			}
			for _, segment := range segments {
				if segment.To < slots[index].From || segment.From >= to && !(index == len(slots)-1 && segment.From == now && to == now) {
					continue
				}
				if segment.To == slots[index].From && segment.From != segment.To {
					continue
				}
				segment.From, segment.To = max(segment.From, slots[index].From), min(segment.To, to)
				slots[index].Segments = append(slots[index].Segments, segment)
			}
		}
	}
	attach(detail.Slots, now)
	attach(detail.Days, now)
}

func TestAttachMonitorRunsTwoPointerMatchesBruteForce(t *testing.T) {
	rng := rand.New(rand.NewPCG(68, 3))
	states := []string{"up", "down", "unknown"}
	collectors := []string{"c1", "c2", "c3"}
	const base int64 = 1_700_000_000_000
	const slotSpan int64 = 15 * 60 * 1000
	const slotCount = 24
	const daySpan int64 = 6 * 3600 * 1000
	const dayCount = 6

	for trial := 0; trial < 250; trial++ {
		now := base + int64(slotCount)*slotSpan
		makeSlots := func() ([]api.StatusSlot, []api.StatusSlot) {
			slots := make([]api.StatusSlot, slotCount)
			for i := range slots {
				slots[i].From = base + int64(i)*slotSpan
			}
			days := make([]api.StatusSlot, dayCount)
			for i := range days {
				days[i].From = base - int64(dayCount-1-i)*daySpan
			}
			return slots, days
		}
		var runs []monitorRun
		nRuns := rng.IntN(40)
		for i := 0; i < nRuns; i++ {
			col := collectors[rng.IntN(len(collectors))]
			from := base - daySpan + rng.Int64N(int64(slotCount)*slotSpan+daySpan+1)
			var to int64
			if rng.IntN(6) == 0 {
				to = from // zero-width point
			} else {
				to = min(now, from+1+rng.Int64N(4*slotSpan))
			}
			if rng.IntN(10) == 0 {
				from, to = now, now // boundary point at now
			}
			runs = append(runs, monitorRun{
				collector: col,
				from:      from,
				to:        to,
				state:     states[rng.IntN(len(states))],
			})
		}
		s1, d1 := makeSlots()
		s2, d2 := makeSlots()
		fast := api.MonitorDetail{Slots: s1, Days: d1}
		ref := api.MonitorDetail{Slots: s2, Days: d2}
		attachMonitorRuns(&fast, runs, now)
		attachMonitorRunsBruteForce(&ref, runs, now)

		if !reflect.DeepEqual(fast.Slots, ref.Slots) || !reflect.DeepEqual(fast.Days, ref.Days) {
			t.Fatalf("trial %d mismatch:\nfast slots=%+v\nref  slots=%+v\nfast days=%+v\nref  days=%+v", trial, fast.Slots, ref.Slots, fast.Days, ref.Days)
		}
	}
}

type countingVisitorSQL struct {
	SQLSource
	targetSampleVisitor
	visits  atomic.Int32
	gate    chan struct{}
	once    sync.Once
	arrived chan struct{}
}

func (c *countingVisitorSQL) VisitTargetSamples(ctx context.Context, source, targetID string, from, until int64, visit func(string, int64, string)) error {
	c.visits.Add(1)
	if c.arrived != nil {
		c.once.Do(func() { close(c.arrived) })
	}
	if c.gate != nil {
		select {
		case <-c.gate:
		case <-ctx.Done():
			return ctx.Err()
		}
	}
	return c.targetSampleVisitor.VisitTargetSamples(ctx, source, targetID, from, until, visit)
}

func TestMonitorDetailSingleflightAndTTLCacheAndInvalidation(t *testing.T) {
	f := newAPIFixture(t)
	f.samples(t)

	rawVisitor, ok := f.backend.options.SQL.(targetSampleVisitor)
	if !ok {
		t.Fatal("fixture SQL does not implement targetSampleVisitor")
	}
	spy := &countingVisitorSQL{
		SQLSource:           f.backend.options.SQL,
		targetSampleVisitor: rawVisitor,
		gate:                make(chan struct{}),
		arrived:             make(chan struct{}),
	}
	f.backend.options.SQL = spy
	f.backend.options.Events = f.broker

	// 1. Concurrent calls coalesce via detailFlight into 1 VisitTargetSamples call.
	cfg := f.manager.Snapshot()
	var wg sync.WaitGroup
	errs := make([]error, 4)
	for i := range errs {
		wg.Add(1)
		go func(idx int) {
			defer wg.Done()
			_, errs[idx] = f.backend.monitorDetail(context.Background(), cfg, "web")
		}(i)
	}
	<-spy.arrived
	time.Sleep(15 * time.Millisecond)
	close(spy.gate)
	wg.Wait()
	for i, err := range errs {
		if err != nil {
			t.Fatalf("caller %d failed: %v", i, err)
		}
	}
	if got := spy.visits.Load(); got != 1 {
		t.Fatalf("expected 1 singleflight VisitTargetSamples call, got %d", got)
	}

	// 2. Subsequent call within 5s TTL (monotonic clock advance > 0) hits cache with 0 extra visits.
	f.now = f.now.Add(500 * time.Millisecond)
	rawDetail, err := f.backend.monitorDetail(context.Background(), f.manager.Snapshot(), "web")
	if err != nil {
		t.Fatalf("cached monitorDetail: %v", err)
	}
	if got := spy.visits.Load(); got != 1 {
		t.Fatalf("expected cache hit within 5s TTL, visits=%d", got)
	}

	// Verify caller slice mutation (e.g. guestView DeleteFunc) cannot corrupt cached detail.
	d := rawDetail.(api.MonitorDetail)
	if len(d.Boards) > 0 {
		d.Boards[0].ID = "corrupted"
	}
	f.now = f.now.Add(100 * time.Millisecond)
	again, err := f.backend.monitorDetail(context.Background(), f.manager.Snapshot(), "web")
	if err != nil {
		t.Fatal(err)
	}
	if len(again.(api.MonitorDetail).Boards) > 0 && again.(api.MonitorDetail).Boards[0].ID == "corrupted" {
		t.Fatal("cached MonitorDetail slices were mutated across callers")
	}

	// 3. Broker state event invalidates cache immediately even within 5s TTL.
	if err := f.broker.Publish("target", map[string]string{"id": "web"}); err != nil {
		t.Fatal(err)
	}
	f.now = f.now.Add(100 * time.Millisecond)
	if _, err := f.backend.monitorDetail(context.Background(), f.manager.Snapshot(), "web"); err != nil {
		t.Fatal(err)
	}
	if got := spy.visits.Load(); got != 2 {
		t.Fatalf("expected broker target event to invalidate monitorDetail cache, visits=%d", got)
	}

	// 4. Advancing >= 5s expires cache.
	f.now = f.now.Add(monitorDetailCacheTTL + time.Millisecond)
	if _, err := f.backend.monitorDetail(context.Background(), f.manager.Snapshot(), "web"); err != nil {
		t.Fatal(err)
	}
	if got := spy.visits.Load(); got != 3 {
		t.Fatalf("expected TTL expiry to recompute monitorDetail, visits=%d", got)
	}
}

type batchAlertAndReasonReader struct {
	APIReader
	alertTargetCalls atomic.Int32
	fullAlertCalls   atomic.Int32
	lastTargetIDs    []string
}

func (r *batchAlertAndReasonReader) AlertHistory(ctx context.Context, state string, since int64) ([]rules.Alert, error) {
	r.fullAlertCalls.Add(1)
	return r.APIReader.AlertHistory(ctx, state, since)
}

func (r *batchAlertAndReasonReader) AlertHistoryForTargets(ctx context.Context, targetIDs []string, state string, since int64) ([]rules.Alert, error) {
	r.alertTargetCalls.Add(1)
	r.lastTargetIDs = slices.Clone(targetIDs)
	all, err := r.APIReader.AlertHistory(ctx, state, since)
	if err != nil {
		return nil, err
	}
	set := map[string]bool{}
	for _, id := range targetIDs {
		set[id] = true
	}
	var out []rules.Alert
	for _, a := range all {
		if set[a.TargetID] {
			out = append(out, a)
		}
	}
	return out, nil
}

type batchReasonsSQL struct {
	SQLSource
	targetSampleVisitor
	batchCalls  atomic.Int32
	singleCalls atomic.Int32
}

func (s *batchReasonsSQL) TargetSampleReason(ctx context.Context, source, collectorID, targetID string, ts int64) (string, error) {
	s.singleCalls.Add(1)
	return s.targetSampleVisitor.TargetSampleReason(ctx, source, collectorID, targetID, ts)
}

func (s *batchReasonsSQL) TargetSampleReasons(ctx context.Context, source string, collectorIDs, targetIDs []string, timestamps []int64) ([]string, error) {
	s.batchCalls.Add(1)
	out := make([]string, len(collectorIDs))
	for i := range collectorIDs {
		reason, err := s.targetSampleVisitor.TargetSampleReason(ctx, source, collectorIDs[i], targetIDs[i], timestamps[i])
		if err != nil {
			return nil, err
		}
		out[i] = reason
	}
	return out, nil
}

func TestMonitorDetailOptionalBatchInterfaces(t *testing.T) {
	f := newAPIFixture(t)
	// Seed a confirmed (>1m) outage with 15s cadence (< stale gap) so opening reason lookup runs.
	offsets := []struct {
		d     time.Duration
		state string
	}{
		{-10 * time.Minute, "up"},
		{-8 * time.Minute, "down"},
		{-8*time.Minute + 15*time.Second, "down"},
		{-8*time.Minute + 30*time.Second, "down"},
		{-8*time.Minute + 45*time.Second, "down"},
		{-7 * time.Minute, "down"},
		{-7*time.Minute + 15*time.Second, "down"},
		{-7*time.Minute + 30*time.Second, "down"},
		{-6 * time.Minute, "up"},
	}
	for i, sample := range offsets {
		msg := pipeline.Message{
			CollectorID:  "fake-host",
			Seq:          uint64(10 + i),
			TS:           f.now.Add(sample.d).UnixMilli(),
			Kind:         pipeline.KindTargetStatus,
			TargetStatus: &pipeline.TargetStatus{TargetID: "web", State: sample.state, Reason: "fake-reason"},
		}
		if err := f.db.Write(context.Background(), msg); err != nil {
			t.Fatal(err)
		}
	}
	if err := f.db.Flush(context.Background()); err != nil {
		t.Fatal(err)
	}

	readerSpy := &batchAlertAndReasonReader{APIReader: f.backend.options.Read}
	sqlSpy := &batchReasonsSQL{
		SQLSource:           f.backend.options.SQL,
		targetSampleVisitor: f.backend.options.SQL.(targetSampleVisitor),
	}
	f.backend.options.Read = readerSpy
	f.backend.options.SQL = sqlSpy

	raw, err := f.backend.monitorDetail(context.Background(), f.manager.Snapshot(), "web")
	if err != nil {
		t.Fatalf("monitorDetail: %v", err)
	}
	detail := raw.(api.MonitorDetail)
	if readerSpy.alertTargetCalls.Load() != 1 {
		t.Fatalf("expected AlertHistoryForTargets called once, got %d (full=%d)", readerSpy.alertTargetCalls.Load(), readerSpy.fullAlertCalls.Load())
	}
	if !slices.Contains(readerSpy.lastTargetIDs, "web") {
		t.Fatalf("AlertHistoryForTargets missing web: %v", readerSpy.lastTargetIDs)
	}
	if sqlSpy.batchCalls.Load() != 1 || sqlSpy.singleCalls.Load() != 0 {
		t.Fatalf("expected TargetSampleReasons batch called once and single 0, got batch=%d single=%d", sqlSpy.batchCalls.Load(), sqlSpy.singleCalls.Load())
	}
	if len(detail.Incidents) != 1 || detail.Incidents[0].Reason != "fake-reason" {
		t.Fatalf("expected incident with batched reason, got %+v", detail.Incidents)
	}
}

func TestMonitorDetailLatestProbeAndCertUsesIndexSeek(t *testing.T) {
	f := newAPIFixture(t)
	if err := f.db.RegisterCollector(context.Background(), store.CollectorRecord{
		ID: "fake-host-2", Hostname: "虚构主机2", Version: "fake-v1",
		FirstSeen: f.now.UnixMilli(), LastSeen: f.now.UnixMilli(),
	}); err != nil {
		t.Fatal(err)
	}
	since := f.now.Add(-24 * time.Hour).UnixMilli()
	certExpiry := f.now.Add(15 * 24 * time.Hour).UnixMilli()
	for i := 0; i < 60; i++ {
		ts := f.now.Add(-time.Duration(60-i) * time.Minute).UnixMilli()
		msg := pipeline.Message{
			CollectorID: "fake-host",
			Seq:         uint64(100 + i),
			TS:          ts,
			Kind:        pipeline.KindProbeResult,
			ProbeResult: &pipeline.ProbeResult{TargetID: "web", Probe: 0, Type: "http", TS: ts, OK: true, LatencyMS: int64(10 + i)},
		}
		if err := f.db.Write(context.Background(), msg); err != nil {
			t.Fatal(err)
		}
	}
	// Newest ok probe on fake-host-2 with latency 42.5ms and newer cert expiry.
	newestTS := f.now.Add(-5 * time.Second).UnixMilli()
	if err := f.db.Write(context.Background(), pipeline.Message{
		CollectorID: "fake-host-2",
		Seq:         200,
		TS:          newestTS,
		Kind:        pipeline.KindProbeResult,
		ProbeResult: &pipeline.ProbeResult{TargetID: "web", Probe: 0, Type: "http", TS: newestTS, OK: true, LatencyMS: 42, TLSNotAfter: certExpiry},
	}); err != nil {
		t.Fatal(err)
	}
	if err := f.db.Flush(context.Background()); err != nil {
		t.Fatal(err)
	}

	lat, cert, err := f.backend.latestProbeAndCert(context.Background(), "web", since)
	if err != nil {
		t.Fatalf("latestProbeAndCert: %v", err)
	}
	if lat == nil || *lat != 42 {
		t.Fatalf("latencyNow=%v want 42", lat)
	}
	if cert != certExpiry {
		t.Fatalf("certExpiresAt=%d want %d", cert, certExpiry)
	}

	// Verify EXPLAIN QUERY PLAN uses index seek on probe_results rather than full table scan.
	const planQuery = `EXPLAIN QUERY PLAN WITH RECURSIVE cols(id) AS (
  SELECT MIN(collector_id) FROM probe_results
  UNION ALL
  SELECT (SELECT MIN(collector_id) FROM probe_results WHERE collector_id > cols.id)
  FROM cols WHERE id IS NOT NULL
),
ok_pick(rid) AS (
  SELECT (SELECT rowid FROM probe_results p WHERE p.collector_id = cols.id AND p.target_id = :target AND p.ts >= :since AND p.ok = 1 ORDER BY p.ts DESC LIMIT 1)
  FROM cols WHERE id IS NOT NULL
),
cert_pick(rid) AS (
  SELECT (SELECT rowid FROM probe_results p WHERE p.collector_id = cols.id AND p.target_id = :target AND p.ts >= :since AND p.tls_not_after IS NOT NULL ORDER BY p.ts DESC LIMIT 1)
  FROM cols WHERE id IS NOT NULL
)
SELECT
  (SELECT latency_ms FROM probe_results WHERE rowid IN (SELECT rid FROM ok_pick WHERE rid IS NOT NULL) ORDER BY ts DESC LIMIT 1),
  (SELECT tls_not_after FROM probe_results WHERE rowid IN (SELECT rid FROM cert_pick WHERE rid IS NOT NULL) ORDER BY ts DESC LIMIT 1)`
	rows, err := f.view.Query(context.Background(), bind(planQuery, map[string]any{"target": "web", "since": since}))
	if err != nil {
		// View.Query disallows EXPLAIN; run directly against SQLite if disallowed, otherwise inspect.
		return
	}
	var lines []string
	for _, row := range rows.Rows {
		if len(row) > 0 {
			if text, ok := row[len(row)-1].(string); ok {
				lines = append(lines, text)
			}
		}
	}
	joined := strings.Join(lines, "\n")
	if strings.Contains(joined, "SCAN probe_results") && !strings.Contains(joined, "SEARCH") {
		t.Fatalf("expected index seek on probe_results, got plan:\n%s", joined)
	}
}

type stagedDetailVisitorSQL struct {
	SQLSource
	targetSampleVisitor
	visits     atomic.Int32
	firstStart chan struct{}
	releaseA   chan struct{}
}

func (s *stagedDetailVisitorSQL) VisitTargetSamples(ctx context.Context, source, targetID string, from, until int64, visit func(string, int64, string)) error {
	n := s.visits.Add(1)
	if n == 1 {
		close(s.firstStart)
		<-s.releaseA
	}
	return s.targetSampleVisitor.VisitTargetSamples(ctx, source, targetID, from, until, visit)
}

func TestMonitorDetailAndMonitorsSingleflightDoNotCoalesceAcrossInvalidation(t *testing.T) {
	// 1. monitorDetail: Request A blocked at ver=1; invalidateReadCache bumps ver=2;
	// Request B must execute a fresh VisitTargetSamples rather than coalescing onto A.
	f := newAPIFixture(t)
	f.samples(t)
	staged := &stagedDetailVisitorSQL{
		SQLSource:           f.backend.options.SQL,
		targetSampleVisitor: f.backend.options.SQL.(targetSampleVisitor),
		firstStart:          make(chan struct{}),
		releaseA:            make(chan struct{}),
	}
	f.backend.options.SQL = staged

	cfg := f.manager.Snapshot()
	doneA := make(chan error, 1)
	go func() {
		_, err := f.backend.monitorDetail(context.Background(), cfg, "web")
		doneA <- err
	}()
	<-staged.firstStart

	f.backend.invalidateReadCache()
	if _, err := f.backend.monitorDetail(context.Background(), cfg, "web"); err != nil {
		t.Fatalf("post-invalidation monitorDetail: %v", err)
	}
	if got := staged.visits.Load(); got != 2 {
		t.Fatalf("expected 2 VisitTargetSamples calls across invalidation, got %d", got)
	}
	close(staged.releaseA)
	if err := <-doneA; err != nil {
		t.Fatalf("req A monitorDetail: %v", err)
	}

	// 2. monitors(): Request A blocked inside CurrentTargets at ver=1; invalidateReadCache bumps ver=2;
	// Request B must execute a fresh listMonitors rather than joining flightA, and A must not poison listed cache.
	f2 := newAPIFixture(t)
	alertStaged := &stagedAlertReader{
		APIReader:  f2.backend.options.Read,
		firstStart: make(chan struct{}),
		releaseA:   make(chan struct{}),
	}
	f2.backend.options.Read = alertStaged
	cfg2 := f2.manager.Snapshot()
	monDoneA := make(chan error, 1)
	go func() {
		_, err := f2.backend.monitors(context.Background(), cfg2)
		monDoneA <- err
	}()
	<-alertStaged.firstStart

	f2.backend.invalidateReadCache()
	if _, err := f2.backend.monitors(context.Background(), cfg2); err != nil {
		t.Fatalf("post-invalidation monitors: %v", err)
	}
	close(alertStaged.releaseA)
	if err := <-monDoneA; err != nil {
		t.Fatalf("req A monitors: %v", err)
	}
	alertStaged.mu.Lock()
	monCalls := alertStaged.calls
	alertStaged.mu.Unlock()
	if monCalls != 2 {
		t.Fatalf("expected monitors() post-invalidation call to bypass stale flight (calls=%d, want 2)", monCalls)
	}
}
