//go:build windows

// Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor

package webwindow

import (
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
