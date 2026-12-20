// Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor

package app

import (
	"context"
	"database/sql"
	"io/fs"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/LFenX/lg-monitor/internal/api"
	"github.com/LFenX/lg-monitor/internal/update"
)

const (
	housekeepingInterval         = 6 * time.Hour
	housekeepingInitialDelay     = 15 * time.Second
	housekeepingLogMaxBytes      = 10 * 1024 * 1024
	housekeepingOldLogMaxAge     = 7 * 24 * time.Hour
	housekeepingTempMaxAge       = time.Hour
	housekeepingOutboxMaxBytes   = 16 * 1024 * 1024
	housekeepingMetaWALMaxBytes  = 4 * 1024 * 1024
	housekeepingMetaFreeMinPages = 512 // ~2 MiB at 4 KiB pages (when >= 25% of DB)
)

type storeAutoCleaner interface {
	AutoCleanBloated(context.Context) (int64, error)
}

type autoCleanTracker struct {
	mu     sync.Mutex
	status api.StorageAutoCleanStatus
}

func (t *autoCleanTracker) record(at int64, freed int64, removedFiles int) {
	t.mu.Lock()
	t.status.LastRunAt = at
	t.status.LastFreedBytes = freed
	t.status.RemovedFiles = removedFiles
	t.status.Runs++
	t.mu.Unlock()
}

func (t *autoCleanTracker) snapshot() api.StorageAutoCleanStatus {
	t.mu.Lock()
	defer t.mu.Unlock()
	return t.status
}

func (b *APIBackend) runStorageHousekeeping(ctx context.Context) {
	if strings.TrimSpace(b.options.Home) == "" {
		return
	}
	timer := time.NewTimer(housekeepingInitialDelay)
	defer timer.Stop()
	select {
	case <-ctx.Done():
		return
	case <-timer.C:
	}
	b.runHousekeepingPass(ctx)

	ticker := time.NewTicker(housekeepingInterval)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			b.runHousekeepingPass(ctx)
		}
	}
}

func (b *APIBackend) runHousekeepingPass(ctx context.Context) {
	home := filepath.Clean(strings.TrimSpace(b.options.Home))
	if home == "" {
		return
	}
	b.storage.mu.Lock()
	busy := b.storage.running || b.storage.compacting
	if !busy {
		b.storage.compacting = true
	}
	b.storage.mu.Unlock()
	if busy {
		return
	}
	defer func() {
		b.storage.mu.Lock()
		b.storage.compacting = false
		b.storage.mu.Unlock()
	}()
	now := b.options.Now()
	removed, fileFreed := cleanupHomeHousekeeping(home, b.options.Version, now)
	var dbFreed int64

	// Reclaim bloated lgmon.db WAL, freelist, legacy idle 0/0 network adapter rows, redundant inventory
	// snapshots, and over-budget archives automatically without waiting for manual "compact".
	if cleaner, ok := b.options.Write.(storeAutoCleaner); ok {
		cleanCtx, cancel := context.WithTimeout(ctx, 6*time.Minute)
		if reclaimed, err := cleaner.AutoCleanBloated(cleanCtx); err != nil && ctx.Err() == nil {
			b.options.Logger.Warn("Background database auto-clean finished with warning", "error", err)
		} else if reclaimed > 0 {
			dbFreed += reclaimed
		}
		cancel()
	}

	// Safely compact the embedded collector outbox under Outbox.mu when drained and oversized.
	b.outboxCompactMu.Lock()
	compactOutbox := b.outboxCompact
	b.outboxCompactMu.Unlock()
	if compactOutbox != nil {
		outboxPath := filepath.Join(home, "data", "outbox.db")
		beforeOutbox := sqliteFilesBytes(outboxPath)
		if beforeOutbox >= housekeepingOutboxMaxBytes {
			outCtx, cancel := context.WithTimeout(ctx, 2*time.Minute)
			if err := compactOutbox(outCtx); err != nil && ctx.Err() == nil {
				b.options.Logger.Warn("Background outbox auto-compaction returned warning", "error", err)
			} else if afterOutbox := sqliteFilesBytes(outboxPath); beforeOutbox > afterOutbox {
				dbFreed += beforeOutbox - afterOutbox
			}
			cancel()
		}
	}

	// Compact low-churn metadata databases only when their WAL or freelist is meaningfully bloated.
	for _, name := range []string{"auth.db", "pairing.db"} {
		if ctx.Err() != nil {
			break
		}
		metaCtx, cancel := context.WithTimeout(ctx, 30*time.Second)
		dbFreed += compactStandaloneSQLiteIfBloated(metaCtx, filepath.Join(home, "data", name))
		cancel()
	}

	totalFreed := fileFreed + dbFreed
	b.autoClean.record(now.UnixMilli(), totalFreed, removed)
	if removed > 0 || totalFreed > 0 {
		b.options.Logger.Info("Completed periodic storage housekeeping", "removedFiles", removed, "freedBytes", totalFreed, "fileFreedBytes", fileFreed, "dbFreedBytes", dbFreed)
	}
}

func cleanupHomeHousekeeping(home, currentVersion string, now time.Time) (int, int64) {
	var removed int
	var freed int64

	// 1. Trim log files exceeding 10 MiB down to the latest 2 MiB of complete lines and drop stale rotated backups.
	logsDir := filepath.Join(home, "logs")
	if entries, err := os.ReadDir(logsDir); err == nil {
		for _, entry := range entries {
			if entry.IsDir() || entry.Type()&fs.ModeSymlink != 0 {
				continue
			}
			lower := strings.ToLower(entry.Name())
			full := filepath.Join(logsDir, entry.Name())
			if strings.HasSuffix(lower, ".log.old") || strings.HasSuffix(lower, ".log.bak") {
				if info, statErr := entry.Info(); statErr == nil && now.Sub(info.ModTime()) >= housekeepingOldLogMaxAge {
					if os.Remove(full) == nil {
						removed++
						freed += info.Size()
					}
				}
				continue
			}
			if !strings.HasSuffix(lower, ".log") {
				continue
			}
			if info, statErr := os.Stat(full); statErr == nil && info.Size() > housekeepingLogMaxBytes {
				before := info.Size()
				trimSingleLogInPlace(full, logCompactKeepBytes)
				if afterInfo, afterErr := os.Stat(full); afterErr == nil && before > afterInfo.Size() {
					freed += before - afterInfo.Size()
				}
			}
		}
	}

	// 2. Remove stale temporary artifacts older than 1 hour.
	_ = filepath.WalkDir(home, func(path string, entry fs.DirEntry, err error) error {
		if err != nil || entry == nil || entry.IsDir() || entry.Type()&fs.ModeSymlink != 0 {
			return nil
		}
		name := strings.ToLower(entry.Name())
		if !strings.HasSuffix(name, ".tmp") && !strings.HasSuffix(name, ".part") && name != ".lgmon-write-probe" {
			return nil
		}
		info, infoErr := entry.Info()
		if infoErr != nil || now.Sub(info.ModTime()) < housekeepingTempMaxAge {
			return nil
		}
		if os.Remove(path) == nil {
			removed++
			freed += info.Size()
		}
		return nil
	})

	// 3. Remove stale superseded installer executables in <home>/updates, plus user cache & temp setup folders for real homes.
	cleanHome := filepath.Clean(home)
	r, f := update.PruneInstallersOlderThan(filepath.Join(cleanHome, "updates"), currentVersion, now, update.DefaultStaleTempAge)
	removed += r
	freed += f
	if !isTempFixtureHome(cleanHome) {
		r, f = update.PruneUserSessionCaches(currentVersion, now)
		removed += r
		freed += f
	}
	return removed, freed
}

func isTempFixtureHome(cleanHome string) bool {
	tmp := strings.TrimSpace(os.TempDir())
	if tmp == "" {
		return false
	}
	return isSubOrSamePath(filepath.Clean(tmp), cleanHome)
}

func installerUpdateDirs(home string) []string {
	if home == "" {
		return nil
	}
	cleanHome := filepath.Clean(home)
	dirs := []string{filepath.Join(cleanHome, "updates")}
	// Include the current user's cache updates directory for non-test homes (skip temp test fixtures).
	if !isTempFixtureHome(cleanHome) {
		if cache, err := os.UserCacheDir(); err == nil && cache != "" {
			userDir := filepath.Join(filepath.Clean(cache), "lg-monitor", "updates")
			if !strings.EqualFold(userDir, dirs[0]) {
				dirs = append(dirs, userDir)
			}
		}
	}
	return dirs
}

func sqliteFilesBytes(dbPath string) int64 {
	var total int64
	for _, suffix := range []string{"", "-wal", "-shm"} {
		if info, err := os.Stat(dbPath + suffix); err == nil && !info.IsDir() {
			total += info.Size()
		}
	}
	return total
}

func compactStandaloneSQLiteIfBloated(ctx context.Context, dbPath string) int64 {
	info, err := os.Stat(dbPath)
	if err != nil || info.IsDir() || info.Size() == 0 {
		return 0
	}
	before := sqliteFilesBytes(dbPath)
	walSize := int64(0)
	if walInfo, walErr := os.Stat(dbPath + "-wal"); walErr == nil && !walInfo.IsDir() {
		walSize = walInfo.Size()
	}
	uriPath := filepath.ToSlash(dbPath)
	if filepath.VolumeName(dbPath) != "" {
		uriPath = "/" + uriPath
	}
	dsn := (&url.URL{Scheme: "file", Path: uriPath, RawQuery: url.Values{"_pragma": {"busy_timeout(3000)"}}.Encode()}).String()
	db, err := sql.Open("sqlite", dsn)
	if err != nil {
		return 0
	}
	defer db.Close()
	db.SetMaxOpenConns(1)

	var pages, free int64
	_ = db.QueryRowContext(ctx, `SELECT (SELECT page_count FROM pragma_page_count()), (SELECT freelist_count FROM pragma_freelist_count())`).Scan(&pages, &free)
	needVacuum := free >= housekeepingMetaFreeMinPages && free*4 >= pages
	needTruncate := walSize >= housekeepingMetaWALMaxBytes
	if !needVacuum && !needTruncate {
		return 0
	}
	if needVacuum {
		_, _ = db.ExecContext(ctx, "VACUUM")
	}
	var busy, logPages, copied int
	_ = db.QueryRowContext(ctx, "PRAGMA wal_checkpoint(TRUNCATE)").Scan(&busy, &logPages, &copied)
	after := sqliteFilesBytes(dbPath)
	if before > after {
		return before - after
	}
	return 0
}
