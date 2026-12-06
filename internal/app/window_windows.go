//go:build windows

// Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor

package app

import (
	"context"
	"fmt"
	"os"
	"strings"
	"time"

	"github.com/LFenX/lg-monitor/internal/desktop"
	"github.com/LFenX/lg-monitor/internal/update"
)

// OpenAppWindow shows lgmon's full desktop interface in lgmon's own window (lgmon-window.exe). When that
// program is missing it falls back to an Edge app window, without an address bar or tabs, and then to the
// default browser. Browser access remains available alongside the desktop window.
func OpenAppWindow(ctx context.Context, address string) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	// The service has no desktop; a window it started ran as SYSTEM and only showed WebView2's error box.
	if desktop.NoDesktop() {
		return fmt.Errorf("服务进程没有桌面，不打开 lgmon 窗口")
	}
	if !trayPanelURL(address) {
		return fmt.Errorf("lgmon 地址必须为不含凭据、查询参数和片段的 HTTP/HTTPS 地址")
	}
	target := AppWindowURL(address)
	// Clean stale user-profile setup artifacts off-thread even when opening in Edge/browser fallback.
	go func() { _, _ = update.PruneUserSessionCaches("", time.Now()) }()
	// LGMON_WINDOW_DATA keeps a development window's browser profile inside its own home.
	if desktop.OpenWindow(target, os.Getenv("LGMON_WINDOW_DATA")) == nil {
		return nil
	}
	if desktop.OpenEdgeApp(target, 1360, 860) == nil {
		return nil
	}
	return desktop.ShellOpen(target)
}

// AppWindowURL is the full dashboard address opened by the Windows desktop window.
func AppWindowURL(address string) string {
	return strings.TrimRight(address, "/") + "/#/"
}

// StartPageURL is the compact overview page (#/start), kept available from inside the desktop window and URLs.
func StartPageURL(address string) string {
	return strings.TrimRight(address, "/") + "/#/start"
}

func shellOpen(target string) error { return desktop.ShellOpen(target) }

func (NativeTrayOpener) Window(ctx context.Context, address string) error {
	return OpenAppWindow(ctx, address)
}
