//go:build !windows

// Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor

package app

import (
	"context"
	"fmt"
	"net/url"

	"github.com/LFenX/lg-monitor/internal/androidrt"
)

func systemProxyURL() *url.URL { return nil }

func launchRestartHelper(string, func()) (string, error) {
	return "", fmt.Errorf("当前平台不支持自动重启服务")
}

func launchUpdateWindow(context.Context, string, string) error {
	if androidrt.IsAndroid() {
		return fmt.Errorf("请在 Android 客户端内直接下载并安装 APK 更新")
	}
	return fmt.Errorf("Linux 上请在终端运行 sudo lgmon update -y 完成更新")
}
