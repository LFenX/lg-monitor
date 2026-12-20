// Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor

package app

import (
	"bytes"
	"context"
	"database/sql"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"testing/fstest"
	"time"

	"github.com/LFenX/lg-monitor/internal/config"
	"github.com/LFenX/lg-monitor/internal/feishu"
	"github.com/LFenX/lg-monitor/internal/rules"
	"github.com/LFenX/lg-monitor/internal/store"
)

func TestRunHousekeepingPassCleansArtifactsAndSkipsDuringMigration(t *testing.T) {
	ctx := context.Background()
	home := t.TempDir()
	now := time.Date(2026, 12, 6, 12, 0, 0, 0, time.UTC)
	for _, sub := range []string{"logs", "data", "updates"} {
		if err := os.MkdirAll(filepath.Join(home, sub), 0o700); err != nil {
			t.Fatal(err)
		}
	}

	// 11 MiB active log file (exceeds 10 MiB threshold -> trimmed to <= 2 MiB).
	logPath := filepath.Join(home, "logs", "lgmon.log")
	line := bytes.Repeat([]byte("a"), 1023)
	line = append(line, '\n')
	if err := os.WriteFile(logPath, bytes.Repeat(line, 11*1024), 0o600); err != nil {
		t.Fatal(err)
	}
	// Old rotated log (-10d -> deleted) vs recent backup (-1d -> kept).
	oldBackup := filepath.Join(home, "logs", "lgmon.log.old")
	newBackup := filepath.Join(home, "logs", "lgmon.log.bak")
	_ = os.WriteFile(oldBackup, make([]byte, 2048), 0o600)
	_ = os.WriteFile(newBackup, make([]byte, 2048), 0o600)
	_ = os.Chtimes(oldBackup, now.Add(-10*24*time.Hour), now.Add(-10*24*time.Hour))
	_ = os.Chtimes(newBackup, now.Add(-24*time.Hour), now.Add(-24*time.Hour))

	// Stale .tmp / .part (-2h -> deleted) vs fresh .tmp (-5m -> kept).
	staleTmp := filepath.Join(home, "data", "orphan.tmp")
	stalePart := filepath.Join(home, "data", "chunk.part")
	freshTmp := filepath.Join(home, "data", "live.tmp")
	_ = os.WriteFile(staleTmp, make([]byte, 1024), 0o600)
	_ = os.WriteFile(stalePart, make([]byte, 1024), 0o600)
	_ = os.WriteFile(freshTmp, make([]byte, 1024), 0o600)
	_ = os.Chtimes(staleTmp, now.Add(-2*time.Hour), now.Add(-2*time.Hour))
	_ = os.Chtimes(stalePart, now.Add(-2*time.Hour), now.Add(-2*time.Hour))
	_ = os.Chtimes(freshTmp, now.Add(-5*time.Minute), now.Add(-5*time.Minute))

	// Stale superseded installer (< 0.27.0, >1h old -> deleted) vs fresh rollback installer (<1h old -> kept).
	oldInstaller := filepath.Join(home, "updates", "lgmon-setup-0.25.0.exe")
	freshRollback := filepath.Join(home, "updates", "lgmon-setup-0.26.0.exe")
	_ = os.WriteFile(oldInstaller, make([]byte, 4096), 0o600)
	_ = os.WriteFile(freshRollback, make([]byte, 4096), 0o600)
	_ = os.Chtimes(oldInstaller, now.Add(-2*time.Hour), now.Add(-2*time.Hour))
	_ = os.Chtimes(freshRollback, now.Add(-10*time.Minute), now.Add(-10*time.Minute))

	// Tiny outbox.db (< 16 MiB) must NOT trigger outbox compaction; oversized one (>= 16 MiB) MUST.
	outboxPath := filepath.Join(home, "data", "outbox.db")
	_ = os.WriteFile(outboxPath, make([]byte, 17*1024*1024), 0o600)

	dbPath := filepath.Join(home, "data", "lgmon.db")
	db, err := store.Open(ctx, store.Options{Path: dbPath, Now: func() time.Time { return now }, DisableMaintenance: true})
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	view, err := store.OpenViewWithClock(ctx, dbPath, func() time.Time { return now })
	if err != nil {
		t.Fatal(err)
	}
	defer view.Close()
	manager, err := config.NewManager(config.FSLoader{FS: fstest.MapFS{}}, nil)
	if err != nil {
		t.Fatal(err)
	}
	editor, err := config.NewEditor(&apiDocuments{MapFS: fstest.MapFS{}}, manager)
	if err != nil {
		t.Fatal(err)
	}
	backend, err := NewAPIBackend(APIBackendOptions{
		Config:     manager,
		Editor:     editor,
		Read:       view,
		SQL:        view,
		Write:      db,
		Collectors: presenceSourceFunc(func(context.Context) ([]rules.CollectorPresence, error) { return nil, nil }),
		Secrets:    &apiVault{values: map[string][]byte{}},
		NewClient:  func(config.FeishuApp, []byte) (feishu.Client, error) { return nil, nil },
		Now:        func() time.Time { return now },
		Home:       home,
		Version:    "0.27.0",
	})
	if err != nil {
		t.Fatal(err)
	}
	outboxCalls := 0
	backend.SetOutboxCompactor(func(context.Context) error {
		outboxCalls++
		return os.Truncate(outboxPath, 64*1024)
	})

	// Skipped cleanly when a storage migration or compaction is already running.
	backend.storage.mu.Lock()
	backend.storage.running = true
	backend.storage.mu.Unlock()
	backend.runHousekeepingPass(ctx)
	if got := backend.autoClean.snapshot().Runs; got != 0 || outboxCalls != 0 {
		t.Fatalf("expected housekeeping skipped during migration, runs=%d outboxCalls=%d", got, outboxCalls)
	}
	backend.storage.mu.Lock()
	backend.storage.running = false
	backend.storage.compacting = true
	backend.storage.mu.Unlock()
	backend.runHousekeepingPass(ctx)
	if got := backend.autoClean.snapshot().Runs; got != 0 || outboxCalls != 0 {
		t.Fatalf("expected housekeeping skipped during compaction, runs=%d outboxCalls=%d", got, outboxCalls)
	}
	if _, err := backend.compactStorage(ctx); err == nil {
		t.Fatal("expected concurrent compactStorage rejected while compacting")
	}
	if _, err := backend.startStorageMigration(ctx, filepath.Join(t.TempDir(), "next-home")); err == nil {
		t.Fatal("expected startStorageMigration rejected while compacting")
	}
	backend.storage.mu.Lock()
	backend.storage.compacting = false
	backend.storage.mu.Unlock()

	backend.runHousekeepingPass(ctx)

	if info, err := os.Stat(logPath); err != nil || info.Size() > logCompactKeepBytes {
		t.Fatalf("expected oversized log trimmed <= %d, got err=%v size=%v", logCompactKeepBytes, err, info)
	}
	for _, gone := range []string{oldBackup, staleTmp, stalePart, oldInstaller} {
		if _, err := os.Stat(gone); !os.IsNotExist(err) {
			t.Fatalf("expected %s deleted", filepath.Base(gone))
		}
	}
	for _, kept := range []string{newBackup, freshTmp, freshRollback} {
		if _, err := os.Stat(kept); err != nil {
			t.Fatalf("expected %s preserved: %v", filepath.Base(kept), err)
		}
	}
	if outboxCalls != 1 {
		t.Fatalf("expected outbox compactor invoked once, got %d", outboxCalls)
	}
	snap := backend.autoClean.snapshot()
	if snap.Runs != 1 || snap.RemovedFiles != 4 || snap.LastFreedBytes < 20*1024*1024 {
		t.Fatalf("unexpected autoClean stats: %+v", snap)
	}
}

func TestCompactStandaloneSQLiteIfBloated(t *testing.T) {
	ctx := context.Background()
	dbPath := filepath.Join(t.TempDir(), "auth.db")
	db, err := sql.Open("sqlite", dbPath)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := db.ExecContext(ctx, `PRAGMA journal_mode=WAL; CREATE TABLE items(id INTEGER PRIMARY KEY, body TEXT)`); err != nil {
		db.Close()
		t.Fatal(err)
	}
	big := strings.Repeat("z", 64*1024)
	for i := range 60 {
		if _, err := db.ExecContext(ctx, `INSERT INTO items(id, body) VALUES(?, ?)`, i+1, big); err != nil {
			db.Close()
			t.Fatal(err)
		}
	}
	if _, err := db.ExecContext(ctx, `DELETE FROM items; PRAGMA wal_checkpoint(TRUNCATE)`); err != nil {
		db.Close()
		t.Fatal(err)
	}
	_ = db.Close()

	before := sqliteFilesBytes(dbPath)
	freed := compactStandaloneSQLiteIfBloated(ctx, dbPath)
	after := sqliteFilesBytes(dbPath)
	if freed < 2*1024*1024 || after >= before/2 {
		t.Fatalf("expected bloated auth.db compacted: before=%d after=%d freed=%d", before, after, freed)
	}
}
