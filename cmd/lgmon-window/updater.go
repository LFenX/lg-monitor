// Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor

package main

import (
	"context"
	"net/http"
	"runtime"
	"strings"
	"sync"
	"time"

	"github.com/LFenX/lg-monitor/internal/update"
)

// recheck is how often an open window looks for a new version again.
const recheck = 20 * time.Minute

// updater is what the window knows about a newer lgmon, and it does the downloading for the page. Every change
// is sent to the page in full, so the page never has to piece the state together.
type updater struct {
	mu                 sync.Mutex
	current            string
	feed               string
	dir                string
	client             *http.Client
	notify             func(map[string]any)
	state              string
	mode               string
	during             string
	message            string
	release            update.Release
	checked            time.Time
	downloadAfterCheck bool
	applyAfterDownload bool
	rollbackAutoApply  bool
	onApply            func(path string)
	path               string
	// attempt tells a download whether a newer release has taken over from it; cancel stops it.
	attempt int
	cancel  context.CancelFunc
	done    int64
	total   int64
}

func (u *updater) snapshotLocked() map[string]any {
	return map[string]any{
		"type": "update", "state": u.state, "mode": u.mode, "during": u.during, "message": u.message, "current": u.current,
		"version": u.release.Version, "notes": u.release.Notes, "hasPage": u.release.Page != "",
		"size": u.release.Size, "done": u.done, "total": u.total,
	}
}

func (u *updater) snapshot() map[string]any {
	u.mu.Lock()
	defer u.mu.Unlock()
	return u.snapshotLocked()
}

func (u *updater) set(change func()) {
	u.mu.Lock()
	defer u.mu.Unlock()
	change()
	if u.notify != nil {
		u.notify(u.snapshotLocked())
	}
}

// check looks for a newer release, at most every recheck unless forced; a development build never does.
func (u *updater) check(ctx context.Context, force bool) {
	u.checkForUpdate(ctx, force, false, false)
}

func (u *updater) checkForUpdate(ctx context.Context, force, download, autoApply bool) {
	if autoApply {
		download = true
	}
	var start, downloadNow, applyNow, refresh bool
	var checkAttempt int
	u.set(func() {
		if u.current == "" || u.current == "dev" {
			u.state = "dev"
			return
		}
		recent := !force && u.state != "" && u.state != "error" && time.Since(u.checked) < recheck
		failed := u.state == "error" && (u.during == "download" || u.during == "apply")
		switch {
		case u.state == "applying":
			return
		case u.mode == "rollback" && u.state == "downloading":
			return
		case u.mode == "rollback" && (u.state == "ready" || u.state == "error"):
			if !(force && (download || (u.state == "error" && u.during == "check"))) {
				return
			}
			// User explicitly asked to update to latest or forced refresh after a check-stage rollback error.
			u.attempt++
			u.path = ""
			u.release = update.Release{}
			u.rollbackAutoApply = false
		case u.state == "checking":
			u.downloadAfterCheck = u.downloadAfterCheck || download
			u.applyAfterDownload = u.applyAfterDownload || autoApply
			return
		case u.state == "downloading":
			u.applyAfterDownload = u.applyAfterDownload || autoApply
			refresh = !recent
			return
		case u.state == "ready":
			applyNow = autoApply
			refresh = !applyNow && !recent
			return
		case download && u.mode != "rollback" && (u.state == "available" || failed):
			u.applyAfterDownload = u.applyAfterDownload || autoApply
			downloadNow = true
			return
		case u.state == "available":
			refresh = !recent
			return
		case recent && u.mode != "rollback":
			return
		}
		u.attempt++
		checkAttempt = u.attempt
		u.downloadAfterCheck = download
		u.applyAfterDownload = autoApply
		u.rollbackAutoApply = false
		u.mode = "update"
		u.release = update.Release{}
		u.path = ""
		u.state, u.during, u.message = "checking", "", ""
		start = true
	})
	switch {
	case applyNow:
		u.apply(ctx)
		return
	case refresh:
		u.refresh(ctx)
		return
	case downloadNow:
		u.download(ctx)
		return
	case !start:
		return
	}
	checkCtx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	release, err := update.Latest(checkCtx, u.client, u.feed)
	u.set(func() {
		// Bail out if a rollback or newer attempt superseded this check while Latest was in flight.
		if u.mode == "rollback" || u.state != "checking" || u.attempt != checkAttempt {
			return
		}
		u.checked = time.Now()
		u.release = update.Release{}
		switch {
		case err != nil:
			u.state, u.during, u.message = "error", "check", err.Error()
		case release.Version == "" || !update.Newer(release.Version, u.current):
			u.state = "none"
		default:
			u.release, u.state = release, "available"
		}
		downloadNow = u.downloadAfterCheck && u.state == "available"
		u.downloadAfterCheck = false
		if !downloadNow {
			u.applyAfterDownload = false
		}
	})
	if downloadNow {
		u.download(ctx)
	}
}

// newer asks for the latest release and returns it when it is newer than the one on offer. Without an answer
// the one on offer stands.
func (u *updater) newer(ctx context.Context) (update.Release, bool) {
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	release, err := update.Latest(ctx, u.client, u.feed)
	if err != nil || release.Version == "" {
		return update.Release{}, false
	}
	u.mu.Lock()
	defer u.mu.Unlock()
	u.checked = time.Now()
	return release, update.Newer(release.Version, u.release.Version)
}

// refresh replaces an offer that has been overtaken. An update the person already asked for goes on with the
// newer version, so nobody has to install the old one first. Rollback downloads never auto-jump to latest.
func (u *updater) refresh(ctx context.Context) {
	u.mu.Lock()
	isRollback := u.mode == "rollback"
	u.mu.Unlock()
	if isRollback {
		return
	}
	release, newer := u.newer(ctx)
	if !newer {
		return
	}
	again := false
	u.set(func() {
		if u.mode == "rollback" || !update.Newer(release.Version, u.release.Version) {
			return
		}
		switch u.state {
		case "available":
			u.release = release
		case "ready", "downloading":
			u.release, u.path, u.state = release, "", "available"
			u.attempt++
			if u.cancel != nil {
				u.cancel()
			}
			again = true
		}
	})
	if again {
		u.download(ctx)
	}
}

// slowDownload is how long a download may take before the release is looked up once more at its end.
const slowDownload = 30 * time.Second

// download fetches the target installer and checks it; when triggered by auto-apply it runs the installer
// immediately, otherwise the page offers "重启并更新" (or "立即重启并回滚").
func (u *updater) download(parent context.Context) {
	u.mu.Lock()
	retryRollbackVer := ""
	retryRollbackApply := false
	retryRollbackAttempt := 0
	if u.mode == "rollback" && u.state == "error" && u.release.Version != "" && (u.release.URL == "" || u.during == "check") {
		retryRollbackVer = u.release.Version
		retryRollbackApply = u.rollbackAutoApply
		retryRollbackAttempt = u.attempt
	}
	u.mu.Unlock()
	if retryRollbackVer != "" {
		u.rollbackIfAttempt(parent, retryRollbackVer, retryRollbackApply, retryRollbackAttempt, true)
		return
	}
	ctx, cancel := context.WithCancel(parent)
	defer cancel()
	attempt := 0
	isRollback := false
	u.set(func() {
		if u.release.Version != "" && (u.state == "available" || (u.state == "error" && (u.during == "download" || u.during == "apply"))) {
			u.attempt++
			attempt, u.cancel = u.attempt, cancel
			isRollback = u.mode == "rollback"
			if isRollback && u.rollbackAutoApply {
				u.applyAfterDownload = true
			}
			u.state, u.during, u.done, u.total, u.message = "downloading", "", 0, u.release.Size, ""
		}
	})
	if attempt == 0 {
		return
	}
	// The offer may have been on screen for hours; rollback downloads stay pinned to the chosen version.
	release := u.take(ctx, attempt)
	var path string
	var err error
	for {
		started := time.Now()
		path, err = u.fetch(ctx, release, attempt)
		if err != nil || isRollback || time.Since(started) < slowDownload {
			break
		}
		next := u.take(ctx, attempt)
		if next.Version == release.Version {
			break
		}
		release = next
	}
	var applyFn func(string)
	u.set(func() {
		// A newer release took over; its own download reports from here.
		if u.attempt != attempt {
			return
		}
		u.cancel = nil
		if err != nil {
			u.applyAfterDownload = false
			u.state, u.during, u.message = "error", "download", err.Error()
			return
		}
		u.path = path
		if u.dir != "" && release.File != "" {
			// Prune superseded installers only under u.mu after winning the attempt check so a canceled
			// download can never delete a superseding rollback or update installer.
			_, _ = update.PruneInstallers(u.dir, release.File, "")
		}
		if u.applyAfterDownload && u.onApply != nil {
			u.state, u.during, u.message = "applying", "", ""
			applyFn = u.onApply
		} else {
			u.state = "ready"
		}
		u.applyAfterDownload = false
	})
	if applyFn != nil {
		applyFn(path)
	}
}

// take returns the release to download, moving the attempt on to a newer one when there is one (unless rolling back).
func (u *updater) take(ctx context.Context, attempt int) update.Release {
	u.mu.Lock()
	if u.mode == "rollback" {
		rel := u.release
		u.mu.Unlock()
		return rel
	}
	u.mu.Unlock()
	latest, newer := u.newer(ctx)
	var release update.Release
	u.set(func() {
		if newer && u.attempt == attempt && u.mode != "rollback" {
			u.release, u.done, u.total = latest, 0, latest.Size
		}
		release = u.release
	})
	return release
}

func (u *updater) fetch(ctx context.Context, release update.Release, attempt int) (string, error) {
	progress := func(done, total int64) {
		u.set(func() {
			if u.attempt == attempt {
				u.done, u.total = done, total
			}
		})
	}
	download := release
	if u.feed == update.DefaultFeed {
		download.URL = "https://license.lfen.ink/download/native-update/v" + release.Version
	}
	path, err := update.Download(ctx, u.client, download, u.dir, progress)
	if err != nil && ctx.Err() == nil && download.URL != release.URL {
		path, err = update.Download(ctx, u.client, release, u.dir, progress)
	}
	return path, err
}

// rollback fetches a specific published version (typically older) without superseding it with latest,
// verifies its SHA-256 checksum, and runs its installer when ready.
func (u *updater) rollback(parent context.Context, targetVersion string, autoApply bool) {
	u.rollbackIfAttempt(parent, targetVersion, autoApply, 0, false)
}

func (u *updater) rollbackIfAttempt(parent context.Context, targetVersion string, autoApply bool, expectedAttempt int, requireRetry bool) {
	_, _, _, clean, ok := update.ParseStableVersion(targetVersion)
	var attempt int
	ctx, cancel := context.WithCancel(parent)
	defer cancel()
	u.set(func() {
		if u.current == "" || u.current == "dev" {
			u.state = "dev"
			return
		}
		if u.state == "applying" {
			return
		}
		if requireRetry && (u.attempt != expectedAttempt || u.mode != "rollback" || u.state != "error") {
			// A concurrent cancel or Update-to-Latest took over before retry acquired the lock.
			return
		}
		if !ok {
			if u.state == "downloading" || u.state == "ready" {
				return
			}
			u.mode = "rollback"
			u.release = update.Release{}
			u.path = ""
			u.rollbackAutoApply = false
			u.state, u.during, u.message = "error", "check", "无效的目标版本号"
			return
		}
		curClean := strings.TrimPrefix(strings.TrimSpace(u.current), "v")
		if clean == curClean {
			if u.state == "downloading" || u.state == "ready" {
				return
			}
			u.mode = "rollback"
			u.release = update.Release{}
			u.path = ""
			u.rollbackAutoApply = false
			u.state, u.during, u.message = "error", "check", "当前已经在运行目标版本，无需切换"
			return
		}
		if u.cancel != nil {
			u.cancel()
		}
		u.attempt++
		attempt, u.cancel = u.attempt, cancel
		u.mode = "rollback"
		u.release = update.Release{Version: clean}
		u.path = ""
		u.applyAfterDownload = autoApply
		u.rollbackAutoApply = autoApply
		u.state, u.during, u.done, u.total, u.message = "downloading", "", 0, 0, ""
	})
	if attempt == 0 {
		return
	}
	lookupCtx, lookupCancel := context.WithTimeout(ctx, 25*time.Second)
	release, err := update.ReleaseForVersion(lookupCtx, u.client, u.feed, clean, "windows", runtime.GOARCH)
	lookupCancel()
	if err != nil {
		u.set(func() {
			if u.attempt != attempt {
				return
			}
			u.cancel = nil
			u.applyAfterDownload = false
			u.state, u.during, u.message = "error", "download", err.Error()
		})
		return
	}
	u.set(func() {
		if u.attempt != attempt {
			return
		}
		u.release = release
		u.total = release.Size
	})
	path, err := u.fetch(ctx, release, attempt)
	var applyFn func(string)
	u.set(func() {
		if u.attempt != attempt {
			return
		}
		u.cancel = nil
		if err != nil {
			u.applyAfterDownload = false
			u.state, u.during, u.message = "error", "download", err.Error()
			return
		}
		u.path = path
		if u.dir != "" && release.File != "" {
			// Prune superseded installers only under u.mu after winning the attempt check so a canceled
			// download can never delete a superseding rollback or update installer.
			_, _ = update.PruneInstallers(u.dir, release.File, "")
		}
		if u.applyAfterDownload && u.onApply != nil {
			u.state, u.during, u.message = "applying", "", ""
			applyFn = u.onApply
		} else {
			u.state = "ready"
		}
		u.applyAfterDownload = false
	})
	if applyFn != nil {
		applyFn(path)
	}
}

// cancelRollback aborts an active, ready, or failed rollback so the updater cleanly returns to normal update mode.
func (u *updater) cancelRollback() {
	u.set(func() {
		if u.mode != "rollback" || u.state == "applying" {
			return
		}
		if u.cancel != nil {
			u.cancel()
			u.cancel = nil
		}
		u.attempt++
		u.mode = "update"
		u.release = update.Release{}
		u.path = ""
		u.done, u.total = 0, 0
		u.checked = time.Time{}
		u.applyAfterDownload = false
		u.rollbackAutoApply = false
		u.state, u.during, u.message = "none", "", ""
	})
}

// apply runs the downloaded installer, or first gets a newer one that has come out since (unless rolling back).
func (u *updater) apply(ctx context.Context) {
	var path string
	var run func(string)
	var isRollback bool
	u.set(func() {
		if u.state == "ready" && u.path != "" && u.onApply != nil {
			path, run, isRollback = u.path, u.onApply, u.mode == "rollback"
			u.state, u.during, u.message = "applying", "", ""
		}
	})
	if run == nil {
		return
	}
	if !isRollback {
		if release, newer := u.newer(ctx); newer {
			u.set(func() {
				u.release, u.path, u.state = release, "", "available"
				u.applyAfterDownload = true
			})
			u.download(ctx)
			return
		}
	}
	run(path)
}

// ready is the downloaded installer, if there is one.
func (u *updater) ready() (string, bool) {
	u.mu.Lock()
	defer u.mu.Unlock()
	return u.path, u.state == "ready" && u.path != ""
}

func (u *updater) page() string {
	u.mu.Lock()
	defer u.mu.Unlock()
	return u.release.Page
}
