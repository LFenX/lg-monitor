// Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor

package update

import (
	"fmt"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestPruneStaleTempDirsOnlyDeletesOldSetupFolders(t *testing.T) {
	root := t.TempDir()
	now := time.Date(2026, 12, 6, 12, 0, 0, 0, time.UTC)

	oldDir := filepath.Join(root, "lgmon-setup-old123")
	if err := os.MkdirAll(filepath.Join(oldDir, "sub"), 0o700); err != nil {
		t.Fatal(err)
	}
	payload := make([]byte, 4096)
	if err := os.WriteFile(filepath.Join(oldDir, "sub", "engine.bin"), payload, 0o600); err != nil {
		t.Fatal(err)
	}
	oldTime := now.Add(-2 * time.Hour)
	if err := os.Chtimes(oldDir, oldTime, oldTime); err != nil {
		t.Fatal(err)
	}

	freshDir := filepath.Join(root, "lgmon-setup-fresh")
	if err := os.MkdirAll(freshDir, 0o700); err != nil {
		t.Fatal(err)
	}
	freshTime := now.Add(-10 * time.Minute)
	if err := os.Chtimes(freshDir, freshTime, freshTime); err != nil {
		t.Fatal(err)
	}

	otherDir := filepath.Join(root, "other-tool-old")
	if err := os.MkdirAll(otherDir, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.Chtimes(otherDir, oldTime, oldTime); err != nil {
		t.Fatal(err)
	}

	plainFile := filepath.Join(root, "lgmon-setup-notadir")
	if err := os.WriteFile(plainFile, []byte("keep"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.Chtimes(plainFile, oldTime, oldTime); err != nil {
		t.Fatal(err)
	}

	removed, freed := PruneStaleTempDirs(root, now, time.Hour)
	if removed != 1 || freed != int64(len(payload)) {
		t.Fatalf("PruneStaleTempDirs = (%d, %d), want (1, %d)", removed, freed, len(payload))
	}
	if _, err := os.Stat(oldDir); !os.IsNotExist(err) {
		t.Fatalf("old lgmon-setup dir still exists: %v", err)
	}
	for _, keep := range []string{freshDir, otherDir, plainFile} {
		if _, err := os.Stat(keep); err != nil {
			t.Fatalf("expected %s kept: %v", filepath.Base(keep), err)
		}
	}
}

func TestPruneOldLogsKeepsNewestAndFresh(t *testing.T) {
	dir := t.TempDir()
	now := time.Date(2026, 12, 6, 12, 0, 0, 0, time.UTC)

	for i := range 7 {
		p := filepath.Join(dir, fmt.Sprintf("install-%d.log", i))
		if err := os.WriteFile(p, make([]byte, 512), 0o600); err != nil {
			t.Fatal(err)
		}
		mt := now.Add(-time.Duration(7-i) * time.Hour)
		if err := os.Chtimes(p, mt, mt); err != nil {
			t.Fatal(err)
		}
	}
	note := filepath.Join(dir, "keep.txt")
	if err := os.WriteFile(note, []byte("ok"), 0o600); err != nil {
		t.Fatal(err)
	}

	removed, freed := PruneOldLogs(dir, 5, time.Hour, now)
	if removed != 2 || freed != 1024 {
		t.Fatalf("PruneOldLogs = (%d, %d), want (2, 1024)", removed, freed)
	}
	for _, gone := range []string{"install-0.log", "install-1.log"} {
		if _, err := os.Stat(filepath.Join(dir, gone)); !os.IsNotExist(err) {
			t.Fatalf("expected %s removed", gone)
		}
	}
	for _, kept := range []string{"install-2.log", "install-6.log", "keep.txt"} {
		if _, err := os.Stat(filepath.Join(dir, kept)); err != nil {
			t.Fatalf("expected %s kept: %v", kept, err)
		}
	}
}
