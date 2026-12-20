// Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor

package app

import (
	"context"
	"errors"
	"net/http"
	"os"
	"runtime"
	"strings"
	"sync"
	"time"

	"github.com/LFenX/lg-monitor/internal/androidrt"
	"github.com/LFenX/lg-monitor/internal/api"
	"github.com/LFenX/lg-monitor/internal/update"
)

const (
	webUpdateRecheck      = 20 * time.Minute
	releaseHistoryCacheTT = 5 * time.Minute
)

type releaseHistoryCache struct {
	mu       sync.Mutex
	key      string
	releases []update.Release
	fetched  time.Time
}

type systemUpdateManager struct {
	mu      sync.Mutex
	state   string
	during  string
	message string
	release update.Release
	checked time.Time
}

func (b *APIBackend) systemOperation(ctx context.Context, op api.Operation, r api.Request) (any, error) {
	if p, ok := api.CurrentPrincipal(ctx); ok && p.Guest {
		return nil, &api.Fault{Status: 403, Code: "guest_forbidden", Message: "内网访客模式不能执行服务重启或版本更新"}
	}
	switch op {
	case api.RestartSystem:
		return b.handleSystemRestart(ctx)
	case api.GetSystemUpdate:
		return b.systemUpdateSnapshot(), nil
	case api.ListSystemReleases:
		forceRefresh := r.Query != nil && r.Query.Get("refresh") == "1"
		return b.handleListSystemReleases(ctx, forceRefresh)
	case api.ActionSystemUpdate:
		var input api.SystemUpdateActionInput
		if err := api.DecodeBody(r.Body, &input); err != nil {
			return nil, err
		}
		return b.handleSystemUpdateAction(ctx, input.Action, input.Force, input.Version)
	default:
		return nil, invalidAPI("不支持的系统操作")
	}
}

func (b *APIBackend) handleSystemRestart(ctx context.Context) (api.SystemRestartResult, error) {
	if b.options.Restart == nil {
		return api.SystemRestartResult{}, &api.Fault{Status: 503, Code: "restart_unavailable", Message: "当前运行模式不支持网页一键重启"}
	}
	mode, err := b.options.Restart(ctx)
	if err != nil {
		return api.SystemRestartResult{}, &api.Fault{Status: 500, Code: "restart_failed", Message: err.Error(), Cause: err}
	}
	message := "正在重启 lgmon，请稍候几秒…"
	if mode == "service" {
		message = "正在重启 lgmon Windows 服务，请稍候几秒…"
	}
	return api.SystemRestartResult{OK: true, Mode: mode, Message: message}, nil
}

func (b *APIBackend) updateHTTPClient() *http.Client {
	if b.options.UpdateClient != nil {
		return b.options.UpdateClient
	}
	b.updateClientOnce.Do(func() {
		b.updateClient = update.NewSafeHTTPClient(systemProxyURL(), 30*time.Second, b.updateFeedURL())
	})
	return b.updateClient
}

func (b *APIBackend) updateFeedURL() string {
	if b.options.UpdateFeed != "" {
		return b.options.UpdateFeed
	}
	if feed := os.Getenv("LGMON_UPDATE_FEED"); feed != "" {
		return feed
	}
	return update.DefaultFeed
}

func (b *APIBackend) systemUpdateSnapshot() api.SystemUpdateState {
	platform := androidrt.Platform()
	current := strings.TrimPrefix(strings.TrimSpace(b.options.Version), "v")
	if current == "" || current == "dev" {
		return api.SystemUpdateState{State: "dev", Current: "dev", Platform: platform}
	}
	u := &b.updater
	u.mu.Lock()
	defer u.mu.Unlock()
	state := u.state
	if state == "" {
		state = "idle"
	}
	checked := int64(0)
	if !u.checked.IsZero() {
		checked = u.checked.UnixMilli()
	}
	return api.SystemUpdateState{
		State:       state,
		During:      u.during,
		Message:     u.message,
		Current:     current,
		Version:     u.release.Version,
		Platform:    platform,
		Notes:       u.release.Notes,
		Page:        u.release.Page,
		File:        u.release.File,
		DownloadURL: u.release.URL,
		SHA256:      u.release.SHA256,
		Size:        u.release.Size,
		Checked:     checked,
	}
}

func (b *APIBackend) handleListSystemReleases(ctx context.Context, forceRefresh bool) (api.SystemReleasesResult, error) {
	platform := androidrt.Platform()
	current := strings.TrimPrefix(strings.TrimSpace(b.options.Version), "v")
	if current == "" {
		current = "dev"
	}
	feedURL := b.updateFeedURL()
	cacheKey := feedURL + "|" + platform + "|" + runtime.GOARCH
	now := b.options.Now()
	var releases []update.Release
	if !forceRefresh {
		b.releaseHistory.mu.Lock()
		if b.releaseHistory.key == cacheKey && !b.releaseHistory.fetched.IsZero() && now.Sub(b.releaseHistory.fetched) < releaseHistoryCacheTT {
			releases = append([]update.Release(nil), b.releaseHistory.releases...)
		}
		b.releaseHistory.mu.Unlock()
	}
	if releases == nil {
		listCtx, cancel := context.WithTimeout(ctx, 25*time.Second)
		defer cancel()
		fetched, err := update.HistoryForPlatform(listCtx, b.updateHTTPClient(), feedURL, platform, runtime.GOARCH, 30)
		if err != nil {
			return api.SystemReleasesResult{}, &api.Fault{Status: 502, Code: "releases_fetch_failed", Message: err.Error(), Cause: err}
		}
		releases = fetched
		b.releaseHistory.mu.Lock()
		b.releaseHistory.key = cacheKey
		b.releaseHistory.releases = append([]update.Release(nil), fetched...)
		b.releaseHistory.fetched = b.options.Now()
		b.releaseHistory.mu.Unlock()
	}
	items := make([]api.SystemReleaseItem, 0, len(releases))
	for idx, rel := range releases {
		items = append(items, api.SystemReleaseItem{
			Version:          rel.Version,
			Notes:            rel.Notes,
			Page:             rel.Page,
			Published:        rel.Published,
			File:             rel.File,
			DownloadURL:      rel.URL,
			Size:             rel.Size,
			Available:        rel.URL != "",
			Current:          current != "dev" && rel.Version == current,
			Latest:           idx == 0,
			Older:            current != "dev" && update.Newer(current, rel.Version),
			Newer:            current != "dev" && update.Newer(rel.Version, current),
			SupportsRollback: update.SupportsRollback(rel.Version),
		})
	}
	return api.SystemReleasesResult{
		Current:            current,
		Platform:           platform,
		MinRollbackVersion: update.MinRollbackVersion,
		Releases:           items,
	}, nil
}

func (b *APIBackend) handleSystemUpdateAction(ctx context.Context, action string, force bool, targetVersion string) (api.SystemUpdateState, error) {
	platform := androidrt.Platform()
	current := strings.TrimPrefix(strings.TrimSpace(b.options.Version), "v")
	if current == "" || current == "dev" {
		return api.SystemUpdateState{State: "dev", Current: "dev", Platform: platform}, nil
	}
	switch action {
	case "check":
		b.startSystemUpdateCheck(force)
		return b.systemUpdateSnapshot(), nil
	case "refresh", "download", "apply":
		if b.options.OpenUpdateWindow == nil {
			return api.SystemUpdateState{}, &api.Fault{Status: 503, Code: "update_window_unavailable", Message: "当前运行模式无法打开更新小窗"}
		}
		windowAction := action
		if windowAction == "refresh" {
			windowAction = "check"
		}
		if err := b.options.OpenUpdateWindow(ctx, windowAction); err != nil {
			return api.SystemUpdateState{}, &api.Fault{Status: 503, Code: "update_window_unavailable", Message: err.Error(), Cause: err}
		}
		return api.SystemUpdateState{State: "window", Mode: "update", Current: current, Version: b.systemUpdateSnapshot().Version, Platform: platform}, nil
	case "rollback":
		_, _, _, clean, ok := update.ParseStableVersion(targetVersion)
		if !ok {
			return api.SystemUpdateState{}, invalidAPI("请提供有效的目标版本号（例如 0.44.1）")
		}
		if clean == current {
			return api.SystemUpdateState{}, invalidAPI("当前已经在运行目标版本，无需切换")
		}
		verifyCtx, cancel := context.WithTimeout(ctx, 20*time.Second)
		defer cancel()
		rel, err := update.ReleaseForVersion(verifyCtx, b.updateHTTPClient(), b.updateFeedURL(), clean, platform, runtime.GOARCH)
		if err != nil {
			return api.SystemUpdateState{}, &api.Fault{Status: 400, Code: "rollback_target_unavailable", Message: err.Error(), Cause: err}
		}
		if b.options.OpenUpdateWindow == nil {
			return api.SystemUpdateState{}, &api.Fault{Status: 503, Code: "update_window_unavailable", Message: "当前运行模式无法打开桌面窗口执行回滚"}
		}
		if err := b.options.OpenUpdateWindow(ctx, "rollback:"+rel.Version); err != nil {
			return api.SystemUpdateState{}, &api.Fault{Status: 503, Code: "update_window_unavailable", Message: err.Error(), Cause: err}
		}
		return api.SystemUpdateState{
			State:       "window",
			Mode:        "rollback",
			Current:     current,
			Version:     rel.Version,
			Platform:    platform,
			File:        rel.File,
			DownloadURL: rel.URL,
			SHA256:      rel.SHA256,
			Size:        rel.Size,
		}, nil
	default:
		return api.SystemUpdateState{}, invalidAPI("不支持的更新操作，请使用 check、refresh、download、apply 或 rollback")
	}
}

func (b *APIBackend) startSystemUpdateCheck(force bool) {
	u := &b.updater
	now := b.options.Now()
	u.mu.Lock()
	recent := !force && u.state != "" && u.state != "idle" && u.state != "error" && now.Sub(u.checked) < webUpdateRecheck
	if recent || u.state == "checking" {
		u.mu.Unlock()
		return
	}
	u.state, u.during, u.message = "checking", "", ""
	u.mu.Unlock()

	platform := androidrt.Platform()
	current := strings.TrimPrefix(strings.TrimSpace(b.options.Version), "v")
	b.background.Add(1)
	go func() {
		defer b.background.Done()
		checkCtx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
		defer cancel()
		release, err := update.LatestForPlatform(checkCtx, b.updateHTTPClient(), b.updateFeedURL(), platform, runtime.GOARCH)
		u.mu.Lock()
		u.checked = b.options.Now()
		u.release = update.Release{}
		var missing *update.AssetMissingError
		olderMissing := errors.As(err, &missing) && missing.Version != "" && !update.Newer(missing.Version, current)
		switch {
		case olderMissing:
			u.release = update.Release{Version: missing.Version}
			u.state, u.during, u.message = "none", "", ""
		case err != nil:
			u.state, u.during, u.message = "error", "check", err.Error()
		case release.Version == "" || !update.Newer(release.Version, current):
			u.release = release
			u.state, u.during, u.message = "none", "", ""
		default:
			u.release = release
			u.state, u.during, u.message = "available", "", ""
		}
		u.mu.Unlock()
	}()
}
