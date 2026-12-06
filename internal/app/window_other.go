//go:build !windows

// Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor

package app

import (
	"context"
	"fmt"
	"strings"
)

// OpenAppWindow is the Windows start window; other systems open the panel in a browser themselves.
func OpenAppWindow(context.Context, string) error {
	return fmt.Errorf("lgmon 小窗口仅支持 Windows 10/11")
}

// AppWindowURL is the full dashboard address opened by the Windows desktop window.
func AppWindowURL(address string) string {
	return strings.TrimRight(address, "/") + "/#/"
}

// StartPageURL is the compact overview page (#/start).
func StartPageURL(address string) string {
	return strings.TrimRight(address, "/") + "/#/start"
}

func (NativeTrayOpener) Window(context.Context, string) error {
	return fmt.Errorf("lgmon 小窗口仅支持 Windows 10/11")
}
