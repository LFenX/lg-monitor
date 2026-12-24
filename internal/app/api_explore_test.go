// Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor

package app

import (
	"context"
	"database/sql"
	"encoding/json"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/LFenX/lg-monitor/internal/api"
	"github.com/LFenX/lg-monitor/internal/collector"
	"github.com/LFenX/lg-monitor/internal/config"
	"github.com/LFenX/lg-monitor/internal/pipeline"
	_ "modernc.org/sqlite"
)

func TestExploreServicesLooseIndexScanAndMixedCase(t *testing.T) {
	f := newAPIFixture(t)
	ctx := context.Background()
	entries := []struct {
		ts        int64
		name      string
		state     string
		startType string
		display   string
	}{
		{f.now.Add(-5 * time.Minute).UnixMilli(), "AlphaSvc", "stopped", "automatic", "Alpha Old"},
		{f.now.Add(-1 * time.Minute).UnixMilli(), "alphasvc", "running", "automatic", "Alpha Latest"},
		{f.now.Add(-4 * time.Minute).UnixMilli(), "BetaSvc", "running", "automatic", "Beta Old"},
		{f.now.Add(-2 * time.Minute).UnixMilli(), "BetaSvc", "stopped", "automatic", "Beta Stopped"},
		{f.now.Add(-3 * time.Minute).UnixMilli(), "GoneSvc", "running", "manual", "Gone"},
		{f.now.Add(-1 * time.Minute).UnixMilli(), "GoneSvc", "deleted", "manual", "Gone"},
	}
	for i, e := range entries {
		svc := collector.Service{
			Name:        e.name,
			State:       e.state,
			StartType:   e.startType,
			DisplayName: e.display,
		}
		if err := f.db.Write(ctx, pipeline.Message{
			CollectorID:   "fake-host",
			Seq:           uint64(10 + i),
			TS:            e.ts,
			Kind:          pipeline.KindServiceStatus,
			ServiceStatus: &svc,
		}); err != nil {
			t.Fatal(err)
		}
	}
	if err := f.db.Flush(ctx); err != nil {
		t.Fatal(err)
	}

	resp := f.request(t, "GET", "/api/v1/explore?kind=services&collector=fake-host", "read", "", 200)
	var result api.ExploreResult
	if err := json.Unmarshal(resp.Body.Bytes(), &result); err != nil {
		t.Fatal(err)
	}
	if result.Total != 2 || len(result.Items) != 2 {
		t.Fatalf("expected 2 active services (mixed-case dedup + deleted skipped), got total=%d items=%+v", result.Total, result.Items)
	}
	if !strings.EqualFold(result.Items[0].Name, "alphasvc") || result.Items[0].State != "running" || result.Items[0].DisplayName != "Alpha Latest" {
		t.Fatalf("item[0]=%+v want latest running alphasvc", result.Items[0])
	}
	if result.Items[1].Name != "BetaSvc" || result.Items[1].State != "stopped" || result.Counts["attention"] != 1 {
		t.Fatalf("item[1]=%+v counts=%+v", result.Items[1], result.Counts)
	}

	// Verify EXPLAIN QUERY PLAN uses index search on service_status PK (no full table scan).
	db, err := sql.Open("sqlite", f.dbPath)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	rows, err := db.QueryContext(ctx, `EXPLAIN QUERY PLAN WITH RECURSIVE names(name) AS (
  SELECT MIN(name) FROM service_status WHERE collector_id = 'fake-host'
  UNION ALL
  SELECT (SELECT MIN(name) FROM service_status WHERE collector_id = 'fake-host' AND name > names.name)
  FROM names WHERE name IS NOT NULL
)
SELECT s.name, s.state, s.start_type, s.pid, s.detail, s.ts
FROM names n
JOIN service_status s
  ON s.collector_id = 'fake-host'
 AND s.name = n.name
 AND s.ts = (SELECT MAX(ts) FROM service_status WHERE collector_id = 'fake-host' AND name = n.name)
WHERE n.name IS NOT NULL
ORDER BY s.name`)
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	var plan []string
	for rows.Next() {
		var id, parent, notused int
		var detail string
		if err := rows.Scan(&id, &parent, &notused, &detail); err != nil {
			t.Fatal(err)
		}
		plan = append(plan, detail)
	}
	joined := strings.Join(plan, "\n")
	if strings.Contains(joined, "SCAN service_status") {
		t.Fatalf("expected loose index scan on service_status, got full table scan:\n%s", joined)
	}
	if !strings.Contains(joined, "SEARCH service_status") {
		t.Fatalf("expected SEARCH service_status in query plan:\n%s", joined)
	}
}

type blockingProcessSource struct {
	calls   atomic.Int32
	started chan struct{}
	gate    chan struct{}
	once    sync.Once
}

func (s *blockingProcessSource) QueryProcesses(ctx context.Context, collectorID string, _ *config.Match) (collector.ProcessList, error) {
	s.calls.Add(1)
	s.once.Do(func() { close(s.started) })
	select {
	case <-s.gate:
	case <-ctx.Done():
		return collector.ProcessList{}, ctx.Err()
	}
	return collector.ProcessList{
		CollectedAt: 1700000000000,
		Processes:   []collector.ProcessInfo{{PID: 100, Name: "fake.exe"}},
	}, nil
}

func TestExploreProcessSnapshotSingleflight(t *testing.T) {
	f := newAPIFixture(t)
	src := &blockingProcessSource{started: make(chan struct{}), gate: make(chan struct{})}
	f.backend.options.Processes = src

	var wg sync.WaitGroup
	errs := make([]error, 6)
	for i := range errs {
		wg.Add(1)
		go func(idx int) {
			defer wg.Done()
			_, errs[idx] = f.backend.processSnapshot(context.Background(), "fake-host")
		}(i)
	}
	<-src.started
	time.Sleep(15 * time.Millisecond)
	close(src.gate)
	wg.Wait()

	for i, err := range errs {
		if err != nil {
			t.Fatalf("caller %d failed: %v", i, err)
		}
	}
	if got := src.calls.Load(); got != 1 {
		t.Fatalf("expected 1 singleflight QueryProcesses RPC, got %d", got)
	}
}
