// Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor

package update

import (
	"io/fs"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"
)

const (
	// DefaultStaleTempAge avoids deleting temporary folders belonging to an installer currently running.
	DefaultStaleTempAge = time.Hour
	// DefaultKeepSetupLogs keeps the most recent installer diagnostics while bounding setup log growth.
	DefaultKeepSetupLogs = 5
)

// PruneStaleTempDirs deletes stale lgmon-setup-* extraction folders left in tempRoot after aborted
// or force-closed installs. Symlinks are never followed, and folders newer than maxAge are kept.
func PruneStaleTempDirs(tempRoot string, now time.Time, maxAge time.Duration) (int, int64) {
	tempRoot = strings.TrimSpace(tempRoot)
	if tempRoot == "" {
		return 0, 0
	}
	entries, err := os.ReadDir(tempRoot)
	if err != nil {
		return 0, 0
	}
	var removed int
	var freed int64
	for _, entry := range entries {
		if entry.Type()&fs.ModeSymlink != 0 || !entry.IsDir() {
			continue
		}
		if !strings.HasPrefix(strings.ToLower(entry.Name()), "lgmon-setup-") {
			continue
		}
		info, infoErr := entry.Info()
		if infoErr != nil || now.Sub(info.ModTime()) < maxAge {
			continue
		}
		full := filepath.Join(tempRoot, entry.Name())
		size := dirRegularBytes(full)
		if os.RemoveAll(full) == nil {
			removed++
			freed += size
		}
	}
	return removed, freed
}

// PruneOldLogs keeps the newest keepNewest *.log files in dir and removes older ones past maxAge.
func PruneOldLogs(dir string, keepNewest int, maxAge time.Duration, now time.Time) (int, int64) {
	dir = strings.TrimSpace(dir)
	if dir == "" {
		return 0, 0
	}
	if keepNewest < 0 {
		keepNewest = 0
	}
	entries, err := os.ReadDir(dir)
	if err != nil {
		return 0, 0
	}
	type logFile struct {
		path    string
		size    int64
		modTime time.Time
	}
	var logs []logFile
	for _, entry := range entries {
		if entry.IsDir() || entry.Type()&fs.ModeSymlink != 0 {
			continue
		}
		if !strings.HasSuffix(strings.ToLower(entry.Name()), ".log") {
			continue
		}
		info, infoErr := entry.Info()
		if infoErr != nil {
			continue
		}
		logs = append(logs, logFile{
			path:    filepath.Join(dir, entry.Name()),
			size:    info.Size(),
			modTime: info.ModTime(),
		})
	}
	if len(logs) <= keepNewest {
		return 0, 0
	}
	sort.Slice(logs, func(i, j int) bool {
		if !logs[i].modTime.Equal(logs[j].modTime) {
			return logs[i].modTime.After(logs[j].modTime)
		}
		return logs[i].path > logs[j].path
	})
	var removed int
	var freed int64
	for _, item := range logs[keepNewest:] {
		if now.Sub(item.modTime) < maxAge {
			continue
		}
		if os.Remove(item.path) == nil {
			removed++
			freed += item.size
		}
	}
	return removed, freed
}

// PruneUserSessionCaches removes obsolete installers, stale lgmon-setup-* temp folders, and old setup
// logs inside the current user's profile. Calling this from desktop/window processes covers Windows
// installs where the background service runs as LocalSystem and cannot see the user's cache profile.
func PruneUserSessionCaches(currentVersion string, now time.Time) (int, int64) {
	var removed int
	var freed int64
	if cache, err := os.UserCacheDir(); err == nil && cache != "" {
		base := filepath.Join(filepath.Clean(cache), "lg-monitor")
		// Keep recently downloaded or cache-hit rollback installers protected by DefaultStaleTempAge.
		r, f := PruneInstallersOlderThan(filepath.Join(base, "updates"), currentVersion, now, DefaultStaleTempAge)
		removed += r
		freed += f
		r, f = PruneOldLogs(filepath.Join(base, "setup"), DefaultKeepSetupLogs, DefaultStaleTempAge, now)
		removed += r
		freed += f
	}
	if tmp := strings.TrimSpace(os.TempDir()); tmp != "" {
		cleanTmp := filepath.Clean(tmp)
		r, f := PruneInstallersOlderThan(filepath.Join(cleanTmp, "lgmon-updates"), currentVersion, now, DefaultStaleTempAge)
		removed += r
		freed += f
		r, f = PruneStaleTempDirs(cleanTmp, now, DefaultStaleTempAge)
		removed += r
		freed += f
	}
	return removed, freed
}

func dirRegularBytes(root string) int64 {
	var total int64
	_ = filepath.WalkDir(root, func(_ string, entry fs.DirEntry, err error) error {
		if err != nil || entry == nil || entry.IsDir() || entry.Type()&fs.ModeSymlink != 0 {
			return nil
		}
		if info, infoErr := entry.Info(); infoErr == nil && info.Size() > 0 {
			total += info.Size()
		}
		return nil
	})
	return total
}
