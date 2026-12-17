// Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor

package store

import (
	"context"
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/LFenX/lg-monitor/internal/collector"
	"github.com/LFenX/lg-monitor/internal/pipeline"
)

func TestCurrentTargetsUsesLooseIndexScanAndReturnsLatestRows(t *testing.T) {
	ctx := context.Background()
	now := time.UnixMilli(2_000_000_000_000)
	s := openStore(t, Options{Now: func() time.Time { return now }, DisableMaintenance: true})

	// Seed 2 collectors x 4 targets x 500 samples = 4,000 rows so a full scan vs seek difference is unmistakable.
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		t.Fatal(err)
	}
	stmt, err := tx.PrepareContext(ctx, `INSERT INTO target_status(collector_id,target_id,ts,state,detail) VALUES(?,?,?,?,?)`)
	if err != nil {
		t.Fatal(err)
	}
	for c := 1; c <= 2; c++ {
		cid := fmt.Sprintf("host-%d", c)
		for ti := 1; ti <= 4; ti++ {
			tid := fmt.Sprintf("svc-%d", ti)
			for i := 0; i < 500; i++ {
				ts := now.Add(-time.Duration(500-i) * 10 * time.Second).UnixMilli()
				state := "up"
				if i == 499 && ti == 2 {
					state = "down"
				}
				if _, err := stmt.ExecContext(ctx, cid, tid, ts, state, fmt.Sprintf(`{"n":%d}`, i)); err != nil {
					t.Fatal(err)
				}
			}
		}
	}
	stmt.Close()
	if err := tx.Commit(); err != nil {
		t.Fatal(err)
	}

	view, err := OpenViewWithClock(ctx, s.path, func() time.Time { return now })
	if err != nil {
		t.Fatal(err)
	}
	defer view.Close()

	// Verify CurrentTargets returns exact latest rows in (collector_id, target_id) order.
	got, err := view.CurrentTargets(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != 8 {
		t.Fatalf("got %d targets, want 8", len(got))
	}
	wantTS := now.Add(-10 * time.Second).UnixMilli()
	for _, rec := range got {
		if rec.TS != wantTS {
			t.Fatalf("record %s/%s ts=%d want=%d", rec.CollectorID, rec.TargetID, rec.TS, wantTS)
		}
		if string(rec.Detail) != `{"n":499}` {
			t.Fatalf("record %s/%s detail=%s want={\"n\":499}", rec.CollectorID, rec.TargetID, rec.Detail)
		}
		wantState := "up"
		if rec.TargetID == "svc-2" {
			wantState = "down"
		}
		if rec.State != wantState {
			t.Fatalf("record %s/%s state=%s want=%s", rec.CollectorID, rec.TargetID, rec.State, wantState)
		}
	}

	// Verify EXPLAIN QUERY PLAN uses index SEARCHes and never scans the full target_status table.
	planRows, err := view.db.QueryContext(ctx, `EXPLAIN QUERY PLAN WITH RECURSIVE
cols(collector_id) AS (
  SELECT MIN(collector_id) FROM target_status
  UNION ALL
  SELECT (SELECT MIN(collector_id) FROM target_status WHERE collector_id > cols.collector_id)
  FROM cols WHERE collector_id IS NOT NULL
),
pairs(collector_id, target_id) AS (
  SELECT c.collector_id, (SELECT MIN(target_id) FROM target_status WHERE collector_id = c.collector_id)
  FROM cols c WHERE c.collector_id IS NOT NULL
  UNION ALL
  SELECT p.collector_id, (SELECT MIN(target_id) FROM target_status WHERE collector_id = p.collector_id AND target_id > p.target_id)
  FROM pairs p WHERE p.target_id IS NOT NULL
)
SELECT t.collector_id, t.target_id, t.ts, t.state, t.detail
FROM pairs p
JOIN target_status t
  ON t.collector_id = p.collector_id
 AND t.target_id = p.target_id
 AND t.ts = (SELECT MAX(ts) FROM target_status WHERE collector_id = p.collector_id AND target_id = p.target_id)
WHERE p.target_id IS NOT NULL
ORDER BY t.collector_id, t.target_id`)
	if err != nil {
		t.Fatal(err)
	}
	defer planRows.Close()
	for planRows.Next() {
		var id, parent, notused int
		var detail string
		if err := planRows.Scan(&id, &parent, &notused, &detail); err != nil {
			t.Fatal(err)
		}
		if strings.Contains(detail, "SCAN target_status") {
			t.Fatalf("expected index seek on target_status, got full scan: %s", detail)
		}
	}
}

func TestDeviceSnapshotCachesAndRefreshesUsageCorrectly(t *testing.T) {
	ctx := context.Background()
	now := time.UnixMilli(2_000_000_000_000)
	s := openStore(t, Options{Now: func() time.Time { return now }, DisableMaintenance: true})
	writeMetric := func(seq uint64, offset time.Duration, withTop string) {
		t.Helper()
		m := &collector.SystemMetrics{
			TS:            now.Add(offset).UnixMilli(),
			CPUPercent:    12.5,
			MemoryPercent: 40,
			MemoryUsed:    1000,
			MemoryTotal:   2500,
		}
		if withTop != "" {
			m.Top = []collector.ProcessUsage{{Name: withTop, Count: 1, RSS: 1234}}
		}
		if err := s.Write(ctx, pipeline.Message{
			CollectorID:   "host-a",
			Seq:           seq,
			TS:            m.TS,
			Kind:          pipeline.KindSystemMetrics,
			SystemMetrics: m,
		}); err != nil {
			t.Fatal(err)
		}
		if err := s.Flush(ctx); err != nil {
			t.Fatal(err)
		}
	}

	view, err := OpenViewWithClock(ctx, s.path, func() time.Time { return now })
	if err != nil {
		t.Fatal(err)
	}
	defer view.Close()

	// 1. Sample with usage directly in Latest.
	writeMetric(1, -2*time.Minute, "first.exe")
	snap, err := view.DeviceSnapshot(ctx, "host-a")
	if err != nil || snap.Latest == nil || snap.Usage == nil || snap.Usage.Top[0].Name != "first.exe" {
		t.Fatalf("step 1 snap=%+v err=%v", snap, err)
	}

	// 2. Newer sample without usage reuses the cached usage from 1 minute earlier.
	writeMetric(2, -1*time.Minute, "")
	snap, err = view.DeviceSnapshot(ctx, "host-a")
	if err != nil || snap.Usage == nil || snap.Usage.Top[0].Name != "first.exe" {
		t.Fatalf("step 2 snap=%+v err=%v", snap, err)
	}

	// 3. Repeated poll at same Latest.TS hits cache cleanly.
	snap2, err := view.DeviceSnapshot(ctx, "host-a")
	if err != nil || snap2.Usage == nil || snap2.Usage.Top[0].Name != "first.exe" {
		t.Fatalf("step 3 snap=%+v err=%v", snap2, err)
	}

	// 4. Newer sample with updated usage overrides cached value.
	writeMetric(3, -30*time.Second, "second.exe")
	snap, err = view.DeviceSnapshot(ctx, "host-a")
	if err != nil || snap.Usage == nil || snap.Usage.Top[0].Name != "second.exe" {
		t.Fatalf("step 4 snap=%+v err=%v", snap, err)
	}

	// 5. Sample > usageAge later without usage drops expired cached usage.
	writeMetric(4, 15*time.Minute, "")
	snap, err = view.DeviceSnapshot(ctx, "host-a")
	if err != nil || snap.Usage != nil {
		t.Fatalf("step 5 expected expired usage=nil, got %+v err=%v", snap, err)
	}
}

func BenchmarkCurrentTargets100kRows(b *testing.B) {
	ctx := context.Background()
	now := time.UnixMilli(2_000_000_000_000)
	s, err := Open(ctx, Options{Path: b.TempDir() + "/bench.db", Now: func() time.Time { return now }, DisableMaintenance: true})
	if err != nil {
		b.Fatal(err)
	}
	defer s.Close()

	// Seed 12 targets x 8,640 samples (24h @ 10s = 103,680 rows).
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		b.Fatal(err)
	}
	stmt, err := tx.PrepareContext(ctx, `INSERT INTO target_status(collector_id,target_id,ts,state,detail) VALUES(?,?,?,?,?)`)
	if err != nil {
		b.Fatal(err)
	}
	for ti := 1; ti <= 12; ti++ {
		tid := fmt.Sprintf("svc-%02d", ti)
		for i := 0; i < 8640; i++ {
			ts := now.Add(-time.Duration(8640-i) * 10 * time.Second).UnixMilli()
			if _, err := stmt.ExecContext(ctx, "host-1", tid, ts, "up", `{"reason":"running","process":"found"}`); err != nil {
				b.Fatal(err)
			}
		}
	}
	stmt.Close()
	if err := tx.Commit(); err != nil {
		b.Fatal(err)
	}

	view, err := OpenViewWithClock(ctx, s.path, func() time.Time { return now })
	if err != nil {
		b.Fatal(err)
	}
	defer view.Close()

	b.Run("LooseIndexScan", func(b *testing.B) {
		for b.Loop() {
			rows, err := view.CurrentTargets(ctx)
			if err != nil || len(rows) != 12 {
				b.Fatalf("len=%d err=%v", len(rows), err)
			}
		}
	})
	b.Run("LegacyGroupBy", func(b *testing.B) {
		for b.Loop() {
			rows, err := view.db.QueryContext(ctx, `SELECT t.collector_id,t.target_id,t.ts,t.state,t.detail FROM target_status t JOIN (SELECT collector_id,target_id,max(ts) AS ts FROM target_status GROUP BY collector_id,target_id) latest USING(collector_id,target_id,ts) ORDER BY t.collector_id,t.target_id`)
			if err != nil {
				b.Fatal(err)
			}
			n := 0
			for rows.Next() {
				var c, tid, st, d string
				var ts int64
				if err := rows.Scan(&c, &tid, &ts, &st, &d); err != nil {
					rows.Close()
					b.Fatal(err)
				}
				n++
			}
			rows.Close()
			if n != 12 {
				b.Fatalf("len=%d", n)
			}
		}
	})
}
