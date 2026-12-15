//go:build !windows

// Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor

package notify

import (
	"context"

	"github.com/LFenX/lg-monitor/internal/androidrt"
)

type unsupportedToast struct{}

func nativeToastPlatform() ToastPlatform {
	if androidrt.IsAndroid() {
		return newAndroidToastPlatform()
	}
	return unsupportedToast{}
}

func (unsupportedToast) Deliver(context.Context, []byte) (ToastResult, error) {
	return ToastResult{Skipped: true, Reason: "当前平台不支持 Windows 通知"}, nil
}
