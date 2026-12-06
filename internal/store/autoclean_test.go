// Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor

package store

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestAutoCleanBloatedPurgesIdleNICsTrimsSnapshotsAndVacuums(t *testing.T) {
	ctx := context.Background()
	now := time.Date(2026, 12, 6, 12, 0, 0, 0, time.UTC)
	s := openStore(t, Options{
		Now:                func() time.Time { return now },
		DisableMaintenance: true,
	})

	ts := now.Add(-2 * time.Hour).UnixMilli()
	// Seed raw network_metrics: permanently idle 0/0 adapter vs active adapter.
	if _, err := s.db.ExecContext(ctx, `INSERT INTO network_metrics(collector_id,name,ts,bytes_sent,bytes_received,send_bytes_per_sec,receive_bytes_per_sec) VALUES
		('c1','IdleVirtual',?,0,0,0,0),
		('c1','Eth0',?,1000,2000,50,80)`, ts, ts); err != nil {
		t.Fatal(err)
	}
	// Seed metric_minute and metric_hour: IdleVirtual has only 0 rows; Eth0 has active bytes + a quiet 0-rate bucket.
	for _, table := range []string{"metric_minute", "metric_hour"} {
		if _, err := s.db.ExecContext(ctx, `INSERT INTO `+table+`(source_table,collector_id,target_id,name,resource,probe,ts,samples,sum_value,max_value) VALUES
			('network_metrics','c1','','network.bytes_sent','IdleVirtual','',?,1,0,0),
			('network_metrics','c1','','network.send_bytes_per_sec','IdleVirtual','',?,1,0,0),
			('network_metrics','c1','','network.bytes_sent','Eth0','',?,1,1000,1000),
			('network_metrics','c1','','network.send_bytes_per_sec','Eth0','',?,1,0,0)`, ts, ts, ts, ts); err != nil {
			t.Fatal(err)
		}
	}

	// Seed 3 inventory_snapshots all older than 6h so the newest (-7h) must survive while older two are trimmed.
	for i, ago := range []time.Duration{12 * time.Hour, 8 * time.Hour, 7 * time.Hour} {
		if _, err := s.db.ExecContext(ctx, `INSERT INTO inventory_snapshots(collector_id,kind,scope,seq,ts,entries) VALUES('c1','startup','run',?,?,?)`,
			i+1, now.Add(-ago).UnixMilli(), `[{"id":"item"}]`); err != nil {
			t.Fatal(err)
		}
	}

	// Create >= 10 MiB of deleted freelist pages so autoVacuumIfBloated triggers.
	bigPayload := strings.Repeat("x", 128*1024)
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		t.Fatal(err)
	}
	for i := range 90 {
		if _, err := tx.ExecContext(ctx, `INSERT INTO inventory_snapshots(collector_id,kind,scope,seq,ts,entries) VALUES('c1','task','bloat',?,?,?)`,
			100+i, now.Add(-10*time.Hour).UnixMilli()+int64(i), bigPayload); err != nil {
			_ = tx.Rollback()
			t.Fatal(err)
		}
	}
	if err := tx.Commit(); err != nil {
		t.Fatal(err)
	}
	if _, err := s.db.ExecContext(ctx, `DELETE FROM inventory_snapshots WHERE scope='bloat'`); err != nil {
		t.Fatal(err)
	}
	if err := s.Checkpoint(ctx, "TRUNCATE"); err != nil {
		t.Fatal(err)
	}

	var freeBefore int64
	if err := s.db.QueryRowContext(ctx, `PRAGMA freelist_count`).Scan(&freeBefore); err != nil {
		t.Fatal(err)
	}
	if freeBefore < autoVacuumMinFree {
		t.Fatalf("expected seeded freelist >= %d pages, got %d", autoVacuumMinFree, freeBefore)
	}

	freed, err := s.AutoCleanBloated(ctx)
	if err != nil {
		t.Fatalf("AutoCleanBloated: %v", err)
	}
	if freed < 8*1024*1024 {
		t.Fatalf("expected AutoCleanBloated to reclaim >= 8 MiB, got %d bytes", freed)
	}

	// IdleVirtual rows must be gone; Eth0 (including its quiet 0-rate row) must remain intact.
	var idleRaw, activeRaw int
	_ = s.db.QueryRowContext(ctx, `SELECT count(*) FROM network_metrics WHERE name='IdleVirtual'`).Scan(&idleRaw)
	_ = s.db.QueryRowContext(ctx, `SELECT count(*) FROM network_metrics WHERE name='Eth0'`).Scan(&activeRaw)
	if idleRaw != 0 || activeRaw != 1 {
		t.Fatalf("network_metrics after clean: idle=%d active=%d", idleRaw, activeRaw)
	}
	for _, table := range []string{"metric_minute", "metric_hour"} {
		var idleN, activeN int
		_ = s.db.QueryRowContext(ctx, `SELECT count(*) FROM `+table+` WHERE resource='IdleVirtual'`).Scan(&idleN)
		_ = s.db.QueryRowContext(ctx, `SELECT count(*) FROM `+table+` WHERE resource='Eth0'`).Scan(&activeN)
		if idleN != 0 || activeN != 2 {
			t.Fatalf("%s after clean: idle=%d active=%d (want 0, 2)", table, idleN, activeN)
		}
	}

	// Only the newest snapshot (-7h, seq=3) should remain for (c1, startup, run).
	var snapCount, keptSeq int
	if err := s.db.QueryRowContext(ctx, `SELECT count(*), coalesce(max(seq), 0) FROM inventory_snapshots WHERE scope='run'`).Scan(&snapCount, &keptSeq); err != nil {
		t.Fatal(err)
	}
	if snapCount != 1 || keptSeq != 3 {
		t.Fatalf("inventory_snapshots after trim: count=%d seq=%d (want 1, 3)", snapCount, keptSeq)
	}

	var freeAfter int64
	if err := s.db.QueryRowContext(ctx, `PRAGMA freelist_count`).Scan(&freeAfter); err != nil {
		t.Fatal(err)
	}
	if freeAfter >= 64 {
		t.Fatalf("expected freelist compacted near zero, got %d pages", freeAfter)
	}
}

func TestCheckpointTruncatesPhysicallyOversizedWALAfterWrap(t *testing.T) {
	ctx := context.Background()
	s := openStore(t, Options{DisableMaintenance: true})

	payload := strings.Repeat("w", 256*1024)
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		t.Fatal(err)
	}
	for i := range 72 {
		if _, err := tx.ExecContext(ctx, `INSERT INTO inventory_snapshots(collector_id,kind,scope,seq,ts,entries) VALUES('c1','task','wal',?,?,?)`,
			i+1, int64(1000+i), payload); err != nil {
			_ = tx.Rollback()
			t.Fatal(err)
		}
	}
	if err := tx.Commit(); err != nil {
		t.Fatal(err)
	}
	if got := s.walFileSize(); got < walTruncateBytes {
		t.Fatalf("expected WAL >= %d bytes before checkpoint, got %d", walTruncateBytes, got)
	}
	// Run PASSIVE checkpoint + a tiny write so SQLite wraps logical frame counter back near 1 while
	// leaving the physical -wal file oversized on disk.
	if err := s.Checkpoint(ctx, "PASSIVE"); err != nil {
		t.Fatal(err)
	}
	if _, err := s.db.ExecContext(ctx, `INSERT INTO raw_watermarks(table_name,raw_complete_from) VALUES('wal_test',1)`); err != nil {
		t.Fatal(err)
	}
	if got := s.walFileSize(); got < walTruncateBytes {
		t.Fatalf("expected PASSIVE checkpoint to leave physical WAL >= %d bytes, got %d", walTruncateBytes, got)
	}

	s.checkpointAndTruncateIfOversized(ctx)
	if after := s.walFileSize(); after >= walTruncateBytes {
		t.Fatalf("expected physical WAL truncated below %d bytes, still %d", walTruncateBytes, after)
	}
}

func TestCleanExpiredArchivesEnforcesDiskBudgetKeepingNewestDay(t *testing.T) {
	ctx := context.Background()
	now := time.Date(2026, 12, 6, 12, 0, 0, 0, time.UTC)
	s := openStore(t, Options{
		Now:                func() time.Time { return now },
		DisableMaintenance: true,
	})
	s.maxArchiveBytes = 15 * 1024

	days := []struct {
		day   string
		maxTS int64
		size  int
	}{
		{"2026-12-01", now.Add(-5 * 24 * time.Hour).UnixMilli(), 10 * 1024},
		{"2026-12-02", now.Add(-4 * 24 * time.Hour).UnixMilli(), 10 * 1024},
		{"2026-12-03", now.Add(-3 * 24 * time.Hour).UnixMilli(), 10 * 1024},
	}
	for _, d := range days {
		dayDir := filepath.Join(s.archiveDir, d.day)
		if err := os.MkdirAll(dayDir, 0o700); err != nil {
			t.Fatal(err)
		}
		rel := d.day + "/chunk.jsonl.gz"
		if err := os.WriteFile(filepath.Join(dayDir, "chunk.jsonl.gz"), make([]byte, d.size), 0o600); err != nil {
			t.Fatal(err)
		}
		meta := ArchiveChunkMeta{
			ID:              "c-" + d.day,
			Version:         archiveFormatVersion,
			Tier:            "raw",
			Day:             d.day,
			File:            rel,
			MaxTS:           d.maxTS,
			RecordCount:     10,
			CompressedBytes: int64(d.size),
			Verified:        true,
		}
		raw, _ := json.Marshal(meta)
		if err := os.WriteFile(filepath.Join(dayDir, "chunk.meta.json"), raw, 0o600); err != nil {
			t.Fatal(err)
		}
	}

	if err := s.cleanExpiredArchives(ctx, 90*24*time.Hour, now.UnixMilli()); err != nil {
		t.Fatalf("cleanExpiredArchives: %v", err)
	}
	for _, removedDay := range []string{"2026-12-01", "2026-12-02"} {
		if _, err := os.Stat(filepath.Join(s.archiveDir, removedDay)); !os.IsNotExist(err) {
			t.Fatalf("expected old archive day %s evicted, stat err=%v", removedDay, err)
		}
	}
	if _, err := os.Stat(filepath.Join(s.archiveDir, "2026-12-03", "chunk.jsonl.gz")); err != nil {
		t.Fatalf("expected newest archive day preserved: %v", err)
	}
}
