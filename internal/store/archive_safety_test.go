// Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor

package store

import (
	"context"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestSafeArchivePathRejectsTraversalAndCleansOrphans(t *testing.T) {
	dir := t.TempDir()
	for _, bad := range []string{"", "../lgmon.db", "../../etc/passwd", "2026-12-06/../../escape.gz", filepath.Join(dir, "abs.gz")} {
		if _, err := safeArchivePath(dir, bad); err == nil {
			t.Fatalf("expected traversal path %q to be rejected", bad)
		}
	}
	good, err := safeArchivePath(dir, "2026-12-06/raw-1-2-abcdef012345.jsonl.gz")
	if err != nil || !filepath.IsAbs(good) {
		t.Fatalf("valid path rejected: %q %v", good, err)
	}

	s := openStore(t, Options{DisableMaintenance: true})
	dayDir := filepath.Join(s.archiveDir, "2026-11-01")
	if err := os.MkdirAll(dayDir, 0o700); err != nil {
		t.Fatal(err)
	}
	oldOrphan := filepath.Join(dayDir, "orphan-old.jsonl.gz")
	freshOrphan := filepath.Join(dayDir, "orphan-fresh.jsonl.gz")
	if err := os.WriteFile(oldOrphan, []byte("orphan"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(freshOrphan, []byte("fresh"), 0o600); err != nil {
		t.Fatal(err)
	}
	now := time.Now()
	stale := now.Add(-2 * time.Hour)
	_ = os.Chtimes(oldOrphan, stale, stale)
	_ = os.Chtimes(freshOrphan, now, now)

	if err := s.cleanExpiredArchives(context.Background(), 90*24*time.Hour, now.UnixMilli()); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(oldOrphan); !os.IsNotExist(err) {
		t.Fatalf("expected stale orphan to be deleted, stat err=%v", err)
	}
	if _, err := os.Stat(freshOrphan); err != nil {
		t.Fatalf("expected fresh orphan to remain, stat err=%v", err)
	}
}
