//go:build windows

// Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor

package webwindow

import (
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"syscall"
	"testing"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"
)

func TestInitialShowCommand(t *testing.T) {
	if got := initialShowCommand(Options{}); got != swShow {
		t.Fatalf("default showCmd = %d, want %d", got, swShow)
	}
	if got := initialShowCommand(Options{Maximized: true, Resizable: true}); got != swShowMaximized {
		t.Fatalf("maximized resizable showCmd = %d, want %d", got, swShowMaximized)
	}
	if got := initialShowCommand(Options{Maximized: true, Resizable: false}); got != swShow {
		t.Fatalf("non-resizable maximized showCmd = %d, want %d", got, swShow)
	}
	if got := initialShowCommand(Options{Maximized: true, Resizable: true, Dialog: true}); got != swShow {
		t.Fatalf("dialog maximized showCmd = %d, want %d", got, swShow)
	}
}

func TestRunStartupSequenceShowsWindowBeforeWebViewEmbed(t *testing.T) {
	// Guard against regressing to hidden-HWND Embed without visible controller (the v0.41.0 white-screen bug):
	// WebView2 initializes ICoreWebView2Controller.IsVisible from IsWindowVisible(parentWindow), so ShowWindow
	// must run before view.Embed(handle), SetBackgroundColour before view.Resize, and view.Show after Embed.
	src, err := os.ReadFile("window_windows.go")
	if err != nil {
		t.Fatalf("read window_windows.go: %v", err)
	}
	body := string(src)
	runIdx := strings.Index(body, "func Run(opts Options) error")
	if runIdx < 0 {
		t.Fatal("Run function not found")
	}
	runBody := body[runIdx:]

	showIdx := strings.Index(runBody, "procShowWindow.Call(handle, showCmd)")
	embedIdx := strings.Index(runBody, "view.Embed(handle)")
	if showIdx < 0 || embedIdx < 0 {
		t.Fatalf("missing expected startup calls: show=%d embed=%d", showIdx, embedIdx)
	}
	if showIdx >= embedIdx {
		t.Fatalf("procShowWindow (%d) must precede view.Embed (%d) so WebView2 starts visible", showIdx, embedIdx)
	}
	afterEmbed := runBody[embedIdx:]
	bgIdx := strings.Index(afterEmbed, "view.SetBackgroundColour(")
	viewShowIdx := strings.Index(afterEmbed, "view.Show()")
	resizeIdx := strings.Index(afterEmbed, "view.Resize()")
	if bgIdx < 0 || viewShowIdx < 0 || resizeIdx < 0 {
		t.Fatalf("missing post-embed startup calls: bg=%d viewShow=%d resize=%d", bgIdx, viewShowIdx, resizeIdx)
	}
	if bgIdx >= resizeIdx {
		t.Fatalf("expected SetBackgroundColour (%d) < Resize (%d) after Embed", bgIdx, resizeIdx)
	}
	if viewShowIdx >= resizeIdx {
		t.Fatalf("expected view.Show (%d) < Resize (%d) after Embed", viewShowIdx, resizeIdx)
	}
}

func TestPruneWebViewCacheIfStaleRespectsInterval(t *testing.T) {
	dir := t.TempDir()
	trash := filepath.Join(dir, "EBWebView", "WidevineCdm")
	if err := os.MkdirAll(trash, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(trash, "dummy"), []byte("x"), 0o600); err != nil {
		t.Fatal(err)
	}
	PruneWebViewCacheIfStale(dir, 24*time.Hour)
	if _, err := os.Stat(trash); !os.IsNotExist(err) {
		t.Fatalf("expected first prune to remove %s", trash)
	}
	// Recreate trash and verify the stamp skips pruning inside the interval.
	if err := os.MkdirAll(trash, 0o755); err != nil {
		t.Fatal(err)
	}
	PruneWebViewCacheIfStale(dir, 24*time.Hour)
	if _, err := os.Stat(trash); err != nil {
		t.Fatalf("expected second prune within interval to be skipped: %v", err)
	}
}

func TestRunLiveWebViewControllerIsVisible(t *testing.T) {
	if os.Getenv("LGMON_TEST_WEBVIEW") != "1" {
		t.Skip("set LGMON_TEST_WEBVIEW=1 on an interactive Windows desktop to verify live WebView2 visibility")
	}
	if !Available() {
		t.Skip("WebView2 runtime unavailable")
	}
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()
	ole32 := windows.NewLazySystemDLL("ole32.dll")
	if hr, _, _ := ole32.NewProc("CoInitializeEx").Call(0, 2); hr == 0 {
		defer ole32.NewProc("CoUninitialize").Call()
	}

	procIsWindowVisible := user32.NewProc("IsWindowVisible")
	procEnumChildWindows := user32.NewProc("EnumChildWindows")

	for _, tc := range []struct {
		name         string
		customChrome bool
		maximized    bool
		dialog       bool
	}{
		{name: "desktop_restored", customChrome: true, maximized: false},
		{name: "desktop_maximized", customChrome: true, maximized: true},
		{name: "installer_dialog", customChrome: false, maximized: false, dialog: true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			dataDir, err := os.MkdirTemp("", "lgmon-wv-test-*")
			if err != nil {
				t.Fatal(err)
			}
			defer func() {
				for range 20 {
					if os.RemoveAll(dataDir) == nil {
						return
					}
					time.Sleep(100 * time.Millisecond)
				}
			}()
			var (
				ctrlVis     int32
				visChildren int
				pageReady   bool
			)
			err = Run(Options{
				ClassName:    "LGMonTestWebView_" + tc.name,
				Title:        "lgmon test " + tc.name,
				Width:        520,
				Height:       380,
				MinWidth:     320,
				MinHeight:    240,
				Resizable:    !tc.dialog,
				Maximized:    tc.maximized,
				CustomChrome: tc.customChrome,
				Dialog:       tc.dialog,
				DataDir:      dataDir,
				HTML:         `<!doctype html><html><body style="margin:0;background:#1e90ff;color:#fff"><script>window.chrome.webview.postMessage("painted");</script>ok</body></html>`,
				OnMessage: func(w *Window, msg string) {
					if msg != "painted" {
						return
					}
					pageReady = true
					w.Dispatch(func() {
						ctrl := w.view.GetController()
						vtbl := *(**[8]uintptr)(unsafe.Pointer(ctrl))
						_, _, _ = syscall.SyscallN(vtbl[3], uintptr(unsafe.Pointer(ctrl)), uintptr(unsafe.Pointer(&ctrlVis)))
						cb := syscall.NewCallback(func(child, _ uintptr) uintptr {
							if v, _, _ := procIsWindowVisible.Call(child); v != 0 {
								visChildren++
							}
							return 1
						})
						procEnumChildWindows.Call(w.handle, cb, 0)
						w.Close()
					})
				},
				OnReady: func(w *Window) {
					go func() {
						time.Sleep(8 * time.Second)
						w.Close()
					}()
				},
			})
			if err != nil {
				t.Fatalf("Run failed: %v", err)
			}
			if !pageReady {
				t.Fatal("WebView2 page never posted painted message")
			}
			if ctrlVis != 1 {
				t.Fatalf("ICoreWebView2Controller.GetIsVisible = %d, want 1", ctrlVis)
			}
			if visChildren == 0 {
				t.Fatal("no visible Chromium child HWNDs found inside parent window")
			}
		})
	}
}

func TestRunLiveWebViewMemoryUsageTargetLevel(t *testing.T) {
	if os.Getenv("LGMON_TEST_WEBVIEW") != "1" {
		t.Skip("set LGMON_TEST_WEBVIEW=1 on an interactive Windows desktop to verify ICoreWebView2_19 memory target level")
	}
	if !Available() {
		t.Skip("WebView2 runtime unavailable")
	}
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()
	ole32 := windows.NewLazySystemDLL("ole32.dll")
	if hr, _, _ := ole32.NewProc("CoInitializeEx").Call(0, 2); hr == 0 {
		defer ole32.NewProc("CoUninitialize").Call()
	}

	dataDir, err := os.MkdirTemp("", "lgmon-wv-mem-*")
	if err != nil {
		t.Fatal(err)
	}
	defer func() {
		for range 20 {
			if os.RemoveAll(dataDir) == nil {
				return
			}
			time.Sleep(100 * time.Millisecond)
		}
	}()

	var (
		supported  bool
		initialLow bool
		afterLow   bool
		afterNorm  bool
		setLowOK   bool
		setNormOK  bool
		ran        bool
	)
	err = Run(Options{
		ClassName: "LGMonTestWebView_MemoryTarget",
		Title:     "lgmon test memory target",
		Width:     480,
		Height:    320,
		Resizable: true,
		DataDir:   dataDir,
		HTML:      `<!doctype html><html><body><script>window.chrome.webview.postMessage("ready");</script>ok</body></html>`,
		OnMessage: func(w *Window, msg string) {
			if msg != "ready" {
				return
			}
			w.Dispatch(func() {
				ran = true
				initialLow, supported = getWebViewMemoryUsageLow(w.view)
				if supported {
					setLowOK = setWebViewMemoryUsageLow(w.view, true)
					afterLow, _ = getWebViewMemoryUsageLow(w.view)
					setNormOK = setWebViewMemoryUsageLow(w.view, false)
					afterNorm, _ = getWebViewMemoryUsageLow(w.view)
				}
				w.Close()
			})
		},
		OnReady: func(w *Window) {
			go func() {
				time.Sleep(8 * time.Second)
				w.Close()
			}()
		},
	})
	if err != nil {
		t.Fatalf("Run failed: %v", err)
	}
	if !ran {
		t.Fatal("WebView2 page did not become ready")
	}
	if !supported {
		t.Skip("installed WebView2 runtime does not expose ICoreWebView2_19")
	}
	if initialLow || !setLowOK || !afterLow || !setNormOK || afterNorm {
		t.Fatalf("unexpected memory target transitions: initialLow=%v setLowOK=%v afterLow=%v setNormOK=%v afterNorm=%v",
			initialLow, setLowOK, afterLow, setNormOK, afterNorm)
	}
}

func TestActivateRequestVersionPackStress150Rounds(t *testing.T) {
	// Built-in actions must round-trip cleanly.
	for _, act := range []string{"check", "download", "apply"} {
		w, l, ok := encodeActivateRequest(act)
		if !ok {
			t.Fatalf("encode(%q) failed", act)
		}
		got, ok := decodeActivateRequest(w, l)
		if !ok || got != act {
			t.Fatalf("decode(%d, %d) = (%q, %v), want (%q, true)", w, l, got, ok, act)
		}
	}

	// Boundary and 150-round deterministic version pack/unpack roundtrips.
	cases := [][3]int{
		{0, 0, 0},
		{0, 44, 1},
		{0, 45, 0},
		{1, 0, 0},
		{1023, 1023, 1023},
		{1023, 0, 1023},
		{0, 1023, 0},
	}
	for r := 0; r < 150; r++ {
		maj := (r*37 + 1) % 1024
		min := (r*131 + 17) % 1024
		pat := (r*257 + 53) % 1024
		cases = append(cases, [3]int{maj, min, pat})
	}
	for _, tc := range cases {
		in := fmt.Sprintf("rollback:v%d.%d.%d", tc[0], tc[1], tc[2])
		want := fmt.Sprintf("rollback:%d.%d.%d", tc[0], tc[1], tc[2])
		w, l, ok := encodeActivateRequest(in)
		if !ok || w != 3 {
			t.Fatalf("encode(%q) = (%d, %d, %v), want w=3 ok=true", in, w, l, ok)
		}
		got, ok := decodeActivateRequest(w, l)
		if !ok || got != want {
			t.Fatalf("decode(%d, %d) = (%q, %v), want (%q, true)", w, l, got, ok, want)
		}
	}

	// Out-of-range (>1023) and malformed strings must be rejected rather than silently truncating bits.
	bad := []string{
		"",
		"unknown",
		"rollback:",
		"rollback:1024.0.0",
		"rollback:0.1024.0",
		"rollback:0.0.1024",
		"rollback:1.2.3-rc1",
		"rollback:../0.44.1",
		"rollback:0.44.1;calc",
	}
	for _, act := range bad {
		if _, _, ok := encodeActivateRequest(act); ok {
			t.Fatalf("encode(%q) unexpectedly succeeded", act)
		}
	}
	if _, ok := decodeActivateRequest(4, 0); ok {
		t.Fatal("decode wParam=4 unexpectedly succeeded")
	}
	if _, ok := decodeActivateRequest(3, uintptr(1)<<30); ok {
		t.Fatal("decode with overflow high bits unexpectedly succeeded")
	}
}

func TestWebViewBrowserArgsAvoidGPUStarvationAndWhitespaceSplitting(t *testing.T) {
	args := webViewBrowserArgs()
	if len(args) == 0 {
		t.Fatal("webViewBrowserArgs returned empty slice")
	}
	var hasDisableComponentUpdate, hasDiskCache, hasJSFlags bool
	for _, arg := range args {
		if strings.TrimSpace(arg) == "" {
			t.Fatalf("unexpected blank browser arg in %q", args)
		}
		if strings.ContainsAny(arg, " \t\r\n") {
			t.Fatalf("browser arg %q contains whitespace; go-webview2 joins args with spaces without quoting", arg)
		}
		if strings.HasPrefix(arg, "--force-gpu-mem-available-mb") {
			t.Fatalf("unexpected GPU memory cap flag %q: capping GPU tile memory starves 4K/HiDPI compositing", arg)
		}
		if strings.HasPrefix(arg, "--num-raster-threads=1") {
			t.Fatalf("unexpected single raster thread cap %q", arg)
		}
		if strings.Contains(arg, "--optimize-for-size") {
			t.Fatalf("unexpected --optimize-for-size in %q", arg)
		}
		switch {
		case arg == "--disable-component-update":
			hasDisableComponentUpdate = true
		case strings.HasPrefix(arg, "--disk-cache-size="):
			hasDiskCache = true
		case strings.HasPrefix(arg, "--js-flags=--max-old-space-size="):
			hasJSFlags = true
		}
	}
	if !hasDisableComponentUpdate || !hasDiskCache || !hasJSFlags {
		t.Fatalf("missing expected baseline flags: componentUpdate=%v diskCache=%v jsFlags=%v",
			hasDisableComponentUpdate, hasDiskCache, hasJSFlags)
	}
}

func TestVisibleWindowDoesNotEnterLowMemoryOrTrimWebViewChildren(t *testing.T) {
	winSrc, err := os.ReadFile("window_windows.go")
	if err != nil {
		t.Fatalf("read window_windows.go: %v", err)
	}
	winBody := string(winSrc)

	// Guard against dropping visible unfocused windows into LOW memory mode on WM_ACTIVATE.
	if strings.Contains(winBody, "idleMemoryTimerID") {
		t.Fatal("window_windows.go must not use an unfocused idle timer to drop visible windows into LOW memory mode")
	}
	if count := strings.Count(winBody, "setWebViewMemoryUsageLow(window.view, true)"); count != 1 {
		t.Fatalf("expected setWebViewMemoryUsageLow(window.view, true) only in the minimized branch, found %d occurrences", count)
	}

	memSrc, err := os.ReadFile("memory_windows.go")
	if err != nil {
		t.Fatalf("read memory_windows.go: %v", err)
	}
	memBody := string(memSrc)
	// Guard against forcibly trimming working sets of WebView2 child GPU/renderer processes.
	for _, forbidden := range []string{"CreateToolhelp32Snapshot", "OpenProcess", "trimWindowProcessTree"} {
		if strings.Contains(memBody, forbidden) {
			t.Fatalf("memory_windows.go must not trim WebView2 child process working sets (found %q)", forbidden)
		}
	}
}
