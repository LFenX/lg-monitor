//go:build windows

// Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor

package webwindow

import (
	"syscall"
	"unsafe"

	"github.com/wailsapp/go-webview2/pkg/edge"
	"golang.org/x/sys/windows"
)

const (
	webViewMemoryTargetNormal uintptr = 0
	webViewMemoryTargetLow    uintptr = 1

	// ICoreWebView2_19 appends get/put_MemoryUsageTargetLevel right after ICoreWebView2_18
	// (3 IUnknown + 116 ICoreWebView2.._18 methods = slots 119 and 120).
	wv19SlotGetMemoryUsageTargetLevel = 119
	wv19SlotPutMemoryUsageTargetLevel = 120
)

// IID_ICoreWebView2_19 = {6921F954-79B0-437F-A997-C85811897C68}
var iidICoreWebView2_19 = windows.GUID{
	Data1: 0x6921f954,
	Data2: 0x79b0,
	Data3: 0x437f,
	Data4: [8]byte{0xa9, 0x97, 0xc8, 0x58, 0x11, 0x89, 0x7c, 0x68},
}

var procSetProcessWorkingSetSize = kernel32.NewProc("SetProcessWorkingSetSize")

type comObject struct {
	vtbl *[128]uintptr
}

func queryWebView19(view *edge.Chromium) *comObject {
	if view == nil {
		return nil
	}
	ctrl := view.GetController()
	if ctrl == nil {
		return nil
	}
	wv2, err := ctrl.GetCoreWebView2()
	if err != nil || wv2 == nil {
		return nil
	}
	base := (*comObject)(unsafe.Pointer(wv2))
	defer func() {
		_, _, _ = syscall.SyscallN(base.vtbl[2], uintptr(unsafe.Pointer(base)))
	}()
	var target *comObject
	hr, _, _ := syscall.SyscallN(
		base.vtbl[0],
		uintptr(unsafe.Pointer(base)),
		uintptr(unsafe.Pointer(&iidICoreWebView2_19)),
		uintptr(unsafe.Pointer(&target)),
	)
	if windows.Handle(hr) != windows.S_OK || target == nil {
		return nil
	}
	return target
}

func getWebViewMemoryUsageLow(view *edge.Chromium) (low bool, ok bool) {
	wv19 := queryWebView19(view)
	if wv19 == nil {
		return false, false
	}
	defer func() {
		_, _, _ = syscall.SyscallN(wv19.vtbl[2], uintptr(unsafe.Pointer(wv19)))
	}()
	var level uint32
	hr, _, _ := syscall.SyscallN(
		wv19.vtbl[wv19SlotGetMemoryUsageTargetLevel],
		uintptr(unsafe.Pointer(wv19)),
		uintptr(unsafe.Pointer(&level)),
	)
	if windows.Handle(hr) != windows.S_OK || (level != uint32(webViewMemoryTargetNormal) && level != uint32(webViewMemoryTargetLow)) {
		return false, false
	}
	return level == uint32(webViewMemoryTargetLow), true
}

func setWebViewMemoryUsageLow(view *edge.Chromium, low bool) bool {
	wv19 := queryWebView19(view)
	if wv19 == nil {
		return false
	}
	defer func() {
		_, _, _ = syscall.SyscallN(wv19.vtbl[2], uintptr(unsafe.Pointer(wv19)))
	}()
	// Probe the getter first so older runtimes or unexpected interfaces fail safe before invoking put_.
	var current uint32
	hr, _, _ := syscall.SyscallN(
		wv19.vtbl[wv19SlotGetMemoryUsageTargetLevel],
		uintptr(unsafe.Pointer(wv19)),
		uintptr(unsafe.Pointer(&current)),
	)
	if windows.Handle(hr) != windows.S_OK || (current != uint32(webViewMemoryTargetNormal) && current != uint32(webViewMemoryTargetLow)) {
		return false
	}
	want := webViewMemoryTargetNormal
	if low {
		want = webViewMemoryTargetLow
	}
	if uint32(want) == current {
		return true
	}
	hr, _, _ = syscall.SyscallN(
		wv19.vtbl[wv19SlotPutMemoryUsageTargetLevel],
		uintptr(unsafe.Pointer(wv19)),
		want,
	)
	return windows.Handle(hr) == windows.S_OK
}

// trimProcessWorkingSet asks Windows to release unused resident pages from the lightweight window host.
// WebView2's own GPU and renderer processes are intentionally left untouched so active compositor tiles
// and graphics caches are never forcibly paged out while the window is rendering.
func trimProcessWorkingSet() {
	_, _, _ = procSetProcessWorkingSetSize.Call(uintptr(windows.CurrentProcess()), ^uintptr(0), ^uintptr(0))
}
