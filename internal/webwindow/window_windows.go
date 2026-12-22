//go:build windows

// Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor

package webwindow

import (
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"
	"unsafe"

	"github.com/LFenX/lg-monitor/internal/update"
	"github.com/wailsapp/go-webview2/pkg/edge"
	"github.com/wailsapp/go-webview2/webviewloader"
	"golang.org/x/sys/windows"
	"golang.org/x/sys/windows/registry"
)

var (
	user32   = windows.NewLazySystemDLL("user32.dll")
	gdi32    = windows.NewLazySystemDLL("gdi32.dll")
	dwmapi   = windows.NewLazySystemDLL("dwmapi.dll")
	kernel32 = windows.NewLazySystemDLL("kernel32.dll")

	procRegisterClassExW              = user32.NewProc("RegisterClassExW")
	procUnregisterClassW              = user32.NewProc("UnregisterClassW")
	procCreateWindowExW               = user32.NewProc("CreateWindowExW")
	procDefWindowProcW                = user32.NewProc("DefWindowProcW")
	procGetMessageW                   = user32.NewProc("GetMessageW")
	procTranslateMessage              = user32.NewProc("TranslateMessage")
	procDispatchMessageW              = user32.NewProc("DispatchMessageW")
	procPostMessageW                  = user32.NewProc("PostMessageW")
	procPostQuitMessage               = user32.NewProc("PostQuitMessage")
	procShowWindow                    = user32.NewProc("ShowWindow")
	procDestroyWindow                 = user32.NewProc("DestroyWindow")
	procUpdateWindow                  = user32.NewProc("UpdateWindow")
	procSetForegroundWindow           = user32.NewProc("SetForegroundWindow")
	procFindWindowW                   = user32.NewProc("FindWindowW")
	procIsIconic                      = user32.NewProc("IsIconic")
	procIsZoomed                      = user32.NewProc("IsZoomed")
	procGetWindowPlacement            = user32.NewProc("GetWindowPlacement")
	procSetWindowTextW                = user32.NewProc("SetWindowTextW")
	procMonitorFromWindow             = user32.NewProc("MonitorFromWindow")
	procGetMonitorInfoW               = user32.NewProc("GetMonitorInfoW")
	procSetWindowPos                  = user32.NewProc("SetWindowPos")
	procLoadCursorW                   = user32.NewProc("LoadCursorW")
	procSendMessageW                  = user32.NewProc("SendMessageW")
	procSendMessageTimeoutW           = user32.NewProc("SendMessageTimeoutW")
	procGetDpiForSystem               = user32.NewProc("GetDpiForSystem")
	procGetDpiForWindow               = user32.NewProc("GetDpiForWindow")
	procSetProcessDpiAwarenessContext = user32.NewProc("SetProcessDpiAwarenessContext")
	procSystemParametersInfoW         = user32.NewProc("SystemParametersInfoW")
	procAdjustWindowRectExForDpi      = user32.NewProc("AdjustWindowRectExForDpi")
	procGetSystemMetrics              = user32.NewProc("GetSystemMetrics")
	procGetSystemMetricsForDpi        = user32.NewProc("GetSystemMetricsForDpi")
	procReleaseCapture                = user32.NewProc("ReleaseCapture")
	procGetCursorPos                  = user32.NewProc("GetCursorPos")
	procCreateIconIndirect            = user32.NewProc("CreateIconIndirect")
	procDestroyIcon                   = user32.NewProc("DestroyIcon")
	procSetTimer                      = user32.NewProc("SetTimer")
	procKillTimer                     = user32.NewProc("KillTimer")
	procCreateDIBSection              = gdi32.NewProc("CreateDIBSection")
	procCreateBitmap                  = gdi32.NewProc("CreateBitmap")
	procCreateSolidBrush              = gdi32.NewProc("CreateSolidBrush")
	procDeleteObject                  = gdi32.NewProc("DeleteObject")
	procDwmSetWindowAttribute         = dwmapi.NewProc("DwmSetWindowAttribute")
	procDwmExtendFrameIntoClientArea  = dwmapi.NewProc("DwmExtendFrameIntoClientArea")
	procGetModuleHandleW              = kernel32.NewProc("GetModuleHandleW")
)

const (
	wmDestroy       = 0x0002
	wmMove          = 0x0003
	wmSize          = 0x0005
	wmActivate      = 0x0006
	wmSetFocus      = 0x0007
	wmClose         = 0x0010
	wmGetMinMaxInfo = 0x0024
	wmSetIcon       = 0x0080
	wmNCCalcSize    = 0x0083
	wmNCLButtonDown = 0x00a1
	wmTimer         = 0x0113
	wmDpiChanged    = 0x02e0
	// wmDispatch runs work queued from other goroutines on the window's own thread, where WebView2 must be used.
	wmDispatch        = 0x8001
	wmActivateRequest = 0x8002

	styleDialog    = 0x00c00000 | 0x00080000              // caption and system menu: only the close button
	styleFixed     = styleDialog | 0x00020000             // and minimize
	styleResizable = styleFixed | 0x00040000 | 0x00010000 // and a sizing frame + maximize button

	swShowMaximized      = 3
	swShow               = 5
	swMinimize           = 6
	swRestore            = 9
	sizeRestored         = 0
	sizeMinimized        = 1
	sizeMaximized        = 2
	settleMemoryTimerID  = 2
	settleMemoryDelayMS  = 8000
	minTrimTimerID       = 3
	minTrimDelayMS       = 2500
	htCaption            = 2
	htTop                = 12
	htTopLeft            = 13
	htTopRight           = 14
	smCXFrame            = 32
	smCYFrame            = 33
	smCXPaddedBorder     = 92
	monitorDefaultToNear = 2
	idcArrow             = 32512
	spiGetWorkArea       = 0x0030
	swpNoSize            = 0x0001
	swpNoMove            = 0x0002
	swpNoZOrder          = 0x0004
	swpNoActivate        = 0x0010
	swpFrameChanged      = 0x0020
	swpShowWindow        = 0x0040
	hwndTopMost          = ^uintptr(0)
	hwndNoTopMost        = ^uintptr(1)

	dwmwaUseImmersiveDarkMode   = 20
	dwmwaWindowCornerPreference = 33
	dwmwaBorderColor            = 34
	dwmwaCaptionColor           = 35
	dwmwaTextColor              = 36
	dwmwaColorDefault           = 0xffffffff
	dwmwcpRound                 = 2
)

// The pages' own background (--bg) and text (--text) in web/src/lgmon.css, so the title bar and the first frame
// before the page paints match it.
var (
	lightBackground = [3]uint8{0xfa, 0xf9, 0xf5}
	darkBackground  = [3]uint8{0x26, 0x26, 0x24}
	lightText       = [3]uint8{0x14, 0x14, 0x13}
	darkText        = [3]uint8{0xfa, 0xf9, 0xf5}
)

type point struct{ X, Y int32 }

type dwmMargins struct{ Left, Right, Top, Bottom int32 }

type ncCalcSizeParams struct {
	Rgrc  [3]rect
	Lppos uintptr
}

type message struct {
	Window         uintptr
	Message        uint32
	WParam, LParam uintptr
	Time           uint32
	Point          point
	Private        uint32
}

type windowClass struct {
	Size        uint32
	Style       uint32
	Procedure   uintptr
	ClassExtra  int32
	WindowExtra int32
	Instance    uintptr
	Icon        uintptr
	Cursor      uintptr
	Background  uintptr
	MenuName    *uint16
	ClassName   *uint16
	SmallIcon   uintptr
}

type minMaxInfo struct {
	Reserved, MaxSize, MaxPosition, MinTrackSize, MaxTrackSize point
}

type windowPlacement struct {
	Length         uint32
	Flags          uint32
	ShowCmd        uint32
	MinPosition    point
	MaxPosition    point
	NormalPosition rect
}

type monitorInfo struct {
	Size    uint32
	Monitor rect
	Work    rect
	Flags   uint32
}

// Options describe one window. Sizes are logical pixels; the window scales them to the screen.
type Options struct {
	// ClassName identifies the window, so a second launch can bring the first one forward.
	ClassName           string
	Title               string
	Width, Height       int
	MinWidth, MinHeight int
	Resizable           bool
	Maximized           bool
	// CustomChrome merges the native Windows title bar into the page while keeping native rounded corners,
	// shadow, Aero Snap, and outer sizing borders. The page draws its own caption buttons and drag area.
	CustomChrome bool
	// Dialog shows only the close button, for a window that is a single step such as the installer.
	Dialog      bool
	DataDir     string
	URL         string
	HTML        string
	Script      string
	OnMessage   func(window *Window, message string)
	OnReady     func(window *Window)
	OnActivate  func(action string)
	OnMaximized func(window *Window, maximized bool)
	// OnClose receives the restored logical client width/height and maximized flag right before closing.
	OnClose func(width, height int, maximized bool)
}

// Window is a running window. Its methods may be called from any goroutine.
type Window struct {
	handle       uintptr
	style        uintptr
	customChrome bool
	view         *edge.Chromium
	dynBigIcon   uintptr
	dynSmallIcon uintptr
	lastIconKey  string
	mu           sync.Mutex
	queue        []func()
}

// Handle returns the underlying Win32 HWND so callers can parent native modal dialogs.
func (w *Window) Handle() uintptr {
	if w == nil {
		return 0
	}
	return w.handle
}

// ErrNoWebView means the WebView2 runtime was found but would not start in this window.
var ErrNoWebView = errors.New("WebView2 没有启动")

// Available reports whether the WebView2 runtime is installed; without it the caller falls back to a browser.
func Available() bool {
	version, err := webviewloader.GetAvailableCoreWebView2BrowserVersionString("")
	return err == nil && version != ""
}

// FocusExisting brings an already open window of this class forward and reports whether there was one.
func FocusExisting(className string) bool {
	return ActivateExisting(className, "")
}

// ExistingProcess is the program file behind an open window of the class, or "" when there is none or it cannot
// be read.
func ExistingProcess(className string) string {
	name, _ := windows.UTF16PtrFromString(className)
	window, _, _ := procFindWindowW.Call(uintptr(unsafe.Pointer(name)), 0)
	if window == 0 {
		return ""
	}
	var pid uint32
	if _, err := windows.GetWindowThreadProcessId(windows.HWND(window), &pid); err != nil || pid == 0 {
		return ""
	}
	process, err := windows.OpenProcess(windows.PROCESS_QUERY_LIMITED_INFORMATION, false, pid)
	if err != nil {
		return ""
	}
	defer windows.CloseHandle(process)
	buffer := make([]uint16, 32768)
	size := uint32(len(buffer))
	if windows.QueryFullProcessImageName(process, 0, &buffer[0], &size) != nil {
		return ""
	}
	return windows.UTF16ToString(buffer[:size])
}

// CloseExisting asks an open window of the class to close and reports whether it is gone.
func CloseExisting(className string, wait time.Duration) bool {
	name, _ := windows.UTF16PtrFromString(className)
	for deadline := time.Now().Add(wait); ; time.Sleep(50 * time.Millisecond) {
		window, _, _ := procFindWindowW.Call(uintptr(unsafe.Pointer(name)), 0)
		if window == 0 {
			return true
		}
		if time.Now().After(deadline) {
			return false
		}
		procPostMessageW.Call(window, wmClose, 0, 0)
	}
}

// ActivateExisting brings the window reliably to the foreground and forwards an update intent.
func ActivateExisting(className, action string) bool {
	name, _ := windows.UTF16PtrFromString(className)
	window, _, _ := procFindWindowW.Call(uintptr(unsafe.Pointer(name)), 0)
	if window == 0 {
		return false
	}
	if minimized, _, _ := procIsIconic.Call(window); minimized != 0 {
		procShowWindow.Call(window, swRestore)
	} else {
		procShowWindow.Call(window, swShow)
	}
	// A topmost pulse lets a window launched or woken from the background surface above the browser reliably.
	procSetWindowPos.Call(window, hwndTopMost, 0, 0, 0, 0, swpNoMove|swpNoSize|swpShowWindow)
	procSetWindowPos.Call(window, hwndNoTopMost, 0, 0, 0, 0, swpNoMove|swpNoSize|swpShowWindow)
	procSetForegroundWindow.Call(window)
	if action == "" {
		return true
	}
	request, payload, ok := encodeActivateRequest(action)
	if !ok {
		return false
	}
	// A frame exists before WebView2 finishes embedding. Report success only when its update handler accepts the request.
	const abortIfHung = 2
	var acknowledged uintptr
	sent, _, _ := procSendMessageTimeoutW.Call(window, wmActivateRequest, request, payload, abortIfHung, 200, uintptr(unsafe.Pointer(&acknowledged)))
	return sent != 0 && acknowledged == 1
}

// encodeActivateRequest packs an updater activation action into Win32 wParam/lParam values.
// Rollback versions pack major/minor/patch into 10-bit segments (0..1023 each) to fit 32-bit lParam without loss.
func encodeActivateRequest(action string) (wParam, lParam uintptr, ok bool) {
	switch action {
	case "check":
		return 0, 0, true
	case "download":
		return 1, 0, true
	case "apply":
		return 2, 0, true
	default:
		ver, hasPrefix := strings.CutPrefix(action, "rollback:")
		if !hasPrefix {
			return 0, 0, false
		}
		maj, min, pat, _, valid := update.ParseStableVersion(ver)
		if !valid || maj < 0 || maj > 0x3ff || min < 0 || min > 0x3ff || pat < 0 || pat > 0x3ff {
			return 0, 0, false
		}
		return 3, uintptr((maj << 20) | (min << 10) | pat), true
	}
}

// decodeActivateRequest unpacks a wmActivateRequest wParam/lParam pair back into a canonical action string.
func decodeActivateRequest(wParam, lParam uintptr) (string, bool) {
	switch wParam {
	case 0:
		return "check", true
	case 1:
		return "download", true
	case 2:
		return "apply", true
	case 3:
		if lParam>>30 != 0 {
			return "", false
		}
		maj := (lParam >> 20) & 0x3ff
		min := (lParam >> 10) & 0x3ff
		pat := lParam & 0x3ff
		return fmt.Sprintf("rollback:%d.%d.%d", maj, min, pat), true
	default:
		return "", false
	}
}

// Dark reports whether Windows apps use the dark theme.
func Dark() bool {
	key, err := registry.OpenKey(registry.CURRENT_USER, `Software\Microsoft\Windows\CurrentVersion\Themes\Personalize`, registry.QUERY_VALUE)
	if err != nil {
		return false
	}
	defer key.Close()
	value, _, err := key.GetIntegerValue("AppsUseLightTheme")
	return err == nil && value == 0
}

// Dispatch runs fn on the window's thread.
func (w *Window) Dispatch(fn func()) {
	w.mu.Lock()
	w.queue = append(w.queue, fn)
	w.mu.Unlock()
	procPostMessageW.Call(w.handle, wmDispatch, 0, 0)
}

// Send delivers a message to the page as a "lgmon-host" event whose detail is data.
func (w *Window) Send(data any) {
	encoded, err := json.Marshal(data)
	if err != nil {
		return
	}
	w.Dispatch(func() {
		w.view.Eval("window.dispatchEvent(new CustomEvent('lgmon-host', { detail: " + string(encoded) + " }))")
	})
}

// Eval runs script in the page.
func (w *Window) Eval(script string) {
	w.Dispatch(func() { w.view.Eval(script) })
}

// Close closes the window, which ends Run.
func (w *Window) Close() { procPostMessageW.Call(w.handle, wmClose, 0, 0) }

// Minimize collapses the window to the taskbar.
func (w *Window) Minimize() {
	w.Dispatch(func() {
		if w.handle != 0 {
			procShowWindow.Call(w.handle, swMinimize)
		}
	})
}

// ToggleMaximize alternates between maximized and restored normal window state.
func (w *Window) ToggleMaximize() {
	w.Dispatch(func() {
		if w.handle == 0 {
			return
		}
		if zoomed, _, _ := procIsZoomed.Call(w.handle); zoomed != 0 {
			procShowWindow.Call(w.handle, swRestore)
		} else {
			procShowWindow.Call(w.handle, swShowMaximized)
		}
	})
}

// IsMaximized reports whether the window is currently maximized.
func (w *Window) IsMaximized() bool {
	if w.handle == 0 {
		return false
	}
	zoomed, _, _ := procIsZoomed.Call(w.handle)
	return zoomed != 0
}

// StartDrag begins a native Windows title-bar move from the current pointer position (supporting Aero Snap).
func (w *Window) StartDrag() {
	w.startNCHit(htCaption)
}

// StartResizeTop begins a native top-edge or top-corner resize ("top", "top-left", or "top-right").
func (w *Window) StartResizeTop(edge string) {
	switch edge {
	case "top-left":
		w.startNCHit(htTopLeft)
	case "top-right":
		w.startNCHit(htTopRight)
	default:
		w.startNCHit(htTop)
	}
}

func (w *Window) startNCHit(hit uintptr) {
	w.Dispatch(func() {
		if w.handle == 0 {
			return
		}
		var pt point
		procGetCursorPos.Call(uintptr(unsafe.Pointer(&pt)))
		procReleaseCapture.Call()
		procSendMessageW.Call(w.handle, wmNCLButtonDown, hit, packCursorLParam(pt.X, pt.Y))
	})
}

// SetTheme dynamically recolours the Windows 11 title bar and WebView2 background to match the page theme.
func (w *Window) SetTheme(dark bool) {
	w.SetAppearance(dark, "", "", "")
}

// SetAppearance updates the Windows 11 DWM frame (dark mode, caption, outer border), WebView2 background,
// and live taskbar/titlebar window icon to match the active UIDIY canvas and accent colors.
func (w *Window) SetAppearance(dark bool, bgHex, accentHex, onAccentHex string) {
	w.Dispatch(func() {
		if w.handle == 0 {
			return
		}
		bg, fg := themePalette(dark)
		if customBg, ok := parseHexRGB(bgHex); ok {
			bg = customBg
		}
		border := uint32(dwmwaColorDefault)
		tileRGB := markTile
		barRGB := markBar
		hasAccent := false
		if customAccent, ok := parseHexRGB(accentHex); ok {
			hasAccent = true
			tileRGB = customAccent
			if customBar, okBar := parseHexRGB(onAccentHex); okBar {
				barRGB = customBar
			}
			// Softly blend the outer 1px Windows 11 border between canvas and accent so it feels native yet cohesive.
			borderMix := 0.34
			if dark {
				borderMix = 0.42
			}
			border = uint32(colorRef(mixRGB(bg, customAccent, borderMix)))
		}
		applyTitlebarTheme(w.handle, dark, bg, fg, border)
		if w.view != nil {
			w.view.SetBackgroundColour(bg[0], bg[1], bg[2], 255)
		}
		if hasAccent {
			key := fmt.Sprintf("%02x%02x%02x|%02x%02x%02x", tileRGB[0], tileRGB[1], tileRGB[2], barRGB[0], barRGB[1], barRGB[2])
			if key != w.lastIconKey {
				dpi := windowDPI(w.handle)
				nextBig := createIconColored(int(scaled(32, dpi)), tileRGB, barRGB)
				nextSmall := createIconColored(int(scaled(16, dpi)), tileRGB, barRGB)
				if nextBig != 0 {
					procSendMessageW.Call(w.handle, wmSetIcon, 1, nextBig)
					if w.dynBigIcon != 0 {
						procDestroyIcon.Call(w.dynBigIcon)
					}
					w.dynBigIcon = nextBig
				}
				if nextSmall != 0 {
					procSendMessageW.Call(w.handle, wmSetIcon, 0, nextSmall)
					if w.dynSmallIcon != 0 {
						procDestroyIcon.Call(w.dynSmallIcon)
					}
					w.dynSmallIcon = nextSmall
				}
				w.lastIconKey = key
			}
		}
	})
}

// SetTitle updates the native window title bar text.
func (w *Window) SetTitle(title string) {
	if title == "" {
		title = "lgmon"
	}
	w.Dispatch(func() {
		ptr, err := windows.UTF16PtrFromString(title)
		if err == nil {
			procSetWindowTextW.Call(w.handle, uintptr(unsafe.Pointer(ptr)))
		}
	})
}

// ResizeTo resizes the window to logical client pixels, un-maximizing first and clamping inside the active monitor.
func (w *Window) ResizeTo(logicalWidth, logicalHeight int) {
	w.ResizeToWithMaximized(logicalWidth, logicalHeight, false)
}

// ResizeToWithMaximized restores a window to logical client bounds and optionally re-maximizes it.
func (w *Window) ResizeToWithMaximized(logicalWidth, logicalHeight int, maximized bool) {
	if logicalWidth <= 0 || logicalHeight <= 0 {
		return
	}
	w.Dispatch(func() {
		if zoomed, _, _ := procIsZoomed.Call(w.handle); zoomed != 0 {
			procShowWindow.Call(w.handle, swRestore)
		}
		dpi := windowDPI(w.handle)
		area := workAreaFor(w.handle)
		width, height := clampFrame(logicalWidth, logicalHeight, w.style, w.customChrome, dpi, area)
		x := area.Left + (area.Right-area.Left-width)/2
		y := area.Top + (area.Bottom-area.Top-height)/2
		procSetWindowPos.Call(w.handle, 0, uintptr(x), uintptr(y), uintptr(width), uintptr(height), swpNoZOrder|swpShowWindow)
		if maximized {
			procShowWindow.Call(w.handle, swShowMaximized)
		}
		if w.view != nil {
			w.view.Resize()
		}
	})
}

// LogicalBounds returns the restored normal client width/height (in logical pixels) and whether the window is maximized.
func (w *Window) LogicalBounds() (int, int, bool) {
	if w.handle == 0 {
		return 0, 0, false
	}
	dpi := windowDPI(w.handle)
	zoomed, _, _ := procIsZoomed.Call(w.handle)
	maximized := zoomed != 0
	var wp windowPlacement
	wp.Length = uint32(unsafe.Sizeof(wp))
	if ok, _, _ := procGetWindowPlacement.Call(w.handle, uintptr(unsafe.Pointer(&wp))); ok == 0 {
		return 0, 0, maximized
	}
	outerW := wp.NormalPosition.Right - wp.NormalPosition.Left
	outerH := wp.NormalPosition.Bottom - wp.NormalPosition.Top
	addW, addH := frameExtras(w.style, w.customChrome, dpi)
	clientW := outerW - addW
	clientH := outerH - addH
	if clientW < 0 {
		clientW = 0
	}
	if clientH < 0 {
		clientH = 0
	}
	return int(clientW) * 96 / int(dpi), int(clientH) * 96 / int(dpi), maximized
}

func metricForDPI(index uintptr, dpi uint32) int32 {
	if procGetSystemMetricsForDpi.Find() == nil {
		val, _, _ := procGetSystemMetricsForDpi.Call(index, uintptr(dpi))
		return int32(val)
	}
	val, _, _ := procGetSystemMetrics.Call(index)
	return int32(val)
}

func customFrameMetrics(dpi uint32) (frameX, frameY int32) {
	pad := metricForDPI(smCXPaddedBorder, dpi)
	return metricForDPI(smCXFrame, dpi) + pad, metricForDPI(smCYFrame, dpi) + pad
}

func frameExtras(style uintptr, customChrome bool, dpi uint32) (addW, addH int32) {
	if customChrome {
		fx, fy := customFrameMetrics(dpi)
		return customChromeInsets(fx, fy)
	}
	chrome := rect{}
	procAdjustWindowRectExForDpi.Call(uintptr(unsafe.Pointer(&chrome)), style, 0, 0, uintptr(dpi))
	return chrome.Right - chrome.Left, chrome.Bottom - chrome.Top
}

func applyCustomChromeFrame(handle uintptr) {
	// Extend 1px of DWM glass at the top so Windows 10/11 keeps crisp drop shadows and rounded corners.
	m := dwmMargins{Top: 1}
	procDwmExtendFrameIntoClientArea.Call(handle, uintptr(unsafe.Pointer(&m)))
	pref := uint32(dwmwcpRound)
	procDwmSetWindowAttribute.Call(handle, dwmwaWindowCornerPreference, uintptr(unsafe.Pointer(&pref)), 4)
	procSetWindowPos.Call(handle, 0, 0, 0, 0, 0, swpFrameChanged|swpNoMove|swpNoSize|swpNoZOrder|swpNoActivate)
}

func themePalette(dark bool) ([3]uint8, [3]uint8) {
	if dark {
		return darkBackground, darkText
	}
	return lightBackground, lightText
}

func applyTitlebarTheme(handle uintptr, dark bool, background, foreground [3]uint8, border uint32) {
	// Windows 11 colours the title bar and 1px outer border like the page; older systems ignore these and keep their own.
	darkMode := uint32(0)
	if dark {
		darkMode = 1
	}
	caption, text := uint32(colorRef(background)), uint32(colorRef(foreground))
	procDwmSetWindowAttribute.Call(handle, dwmwaUseImmersiveDarkMode, uintptr(unsafe.Pointer(&darkMode)), 4)
	procDwmSetWindowAttribute.Call(handle, dwmwaCaptionColor, uintptr(unsafe.Pointer(&caption)), 4)
	procDwmSetWindowAttribute.Call(handle, dwmwaTextColor, uintptr(unsafe.Pointer(&text)), 4)
	procDwmSetWindowAttribute.Call(handle, dwmwaBorderColor, uintptr(unsafe.Pointer(&border)), 4)
}

func windowDPI(handle uintptr) uint32 {
	dpi, _, _ := procGetDpiForWindow.Call(handle)
	if dpi == 0 {
		dpi, _, _ = procGetDpiForSystem.Call()
	}
	if dpi == 0 {
		return 96
	}
	return uint32(dpi)
}

func workAreaFor(handle uintptr) rect {
	if handle != 0 {
		if mon, _, _ := procMonitorFromWindow.Call(handle, monitorDefaultToNear); mon != 0 {
			var info monitorInfo
			info.Size = uint32(unsafe.Sizeof(info))
			if ok, _, _ := procGetMonitorInfoW.Call(mon, uintptr(unsafe.Pointer(&info))); ok != 0 {
				return info.Work
			}
		}
	}
	var area rect
	procSystemParametersInfoW.Call(spiGetWorkArea, 0, uintptr(unsafe.Pointer(&area)), 0)
	return area
}

func clampFrame(logicalWidth, logicalHeight int, style uintptr, customChrome bool, dpi uint32, area rect) (int32, int32) {
	addW, addH := frameExtras(style, customChrome, dpi)
	width, height := scaled(logicalWidth, dpi)+addW, scaled(logicalHeight, dpi)+addH
	margin := scaled(24, dpi)
	if roomW := area.Right - area.Left - margin; roomW > 0 && width > roomW {
		width = roomW
	}
	if roomH := area.Bottom - area.Top - margin; roomH > 0 && height > roomH {
		height = roomH
	}
	return width, height
}

func (w *Window) drain() {
	w.mu.Lock()
	queue := w.queue
	w.queue = nil
	w.mu.Unlock()
	for _, fn := range queue {
		fn()
	}
}

func scaled(value int, dpi uint32) int32 { return int32(value * int(dpi) / 96) }

func colorRef(color [3]uint8) uintptr {
	return uintptr(color[0]) | uintptr(color[1])<<8 | uintptr(color[2])<<16
}

func initialShowCommand(opts Options) uintptr {
	if opts.Maximized && opts.Resizable && !opts.Dialog {
		return swShowMaximized
	}
	return swShow
}

// webViewBrowserArgs returns Chromium flags that suppress unused background components and cap
// disk/V8 caches without starving GPU tile or raster budgets on 4K/HiDPI displays.
// Each element must be a single token with no whitespace because go-webview2 joins them with spaces.
func webViewBrowserArgs() []string {
	return []string{
		"--disable-component-update",
		"--disable-background-networking",
		"--disable-sync",
		"--metrics-recording-only",
		"--no-first-run",
		"--disable-extensions",
		"--disable-default-apps",
		"--disable-domain-reliability",
		"--disable-crash-reporter",
		"--disable-breakpad",
		"--disable-speech-api",
		"--disable-print-preview",
		"--disk-cache-size=8388608",
		"--js-flags=--max-old-space-size=256",
		"--disable-features=msWebOOUI,msPdfOOUI,MediaRouter,OptimizationHints,Translate,BackForwardCache,Prerender2,msEdgeSidebarV2,msSmartScreenProtection,msEdgeCollections,msEdgeShopping",
	}
}

// Run shows the window and returns when it is closed. It must be called from the main goroutine, which the
// WebView2 library has already locked to the main thread.
func Run(opts Options) error {
	// -4 is per-monitor DPI awareness v2: crisp text and the right size on every screen.
	procSetProcessDpiAwarenessContext.Call(^uintptr(3))
	instance, _, _ := procGetModuleHandleW.Call(0)
	dark := Dark()
	background, foreground := themePalette(dark)
	style := uintptr(styleFixed)
	if opts.Resizable {
		style = styleResizable
	}
	if opts.Dialog {
		style = styleDialog
	}
	customChrome := opts.CustomChrome && !opts.Dialog
	window := &Window{style: style, customChrome: customChrome}
	ready := false
	minimized := false
	lowMemory := false
	acceptActivation := false
	lastMaximized := false
	hasMaximizedState := false
	procedure := windows.NewCallback(func(handle, msg, wParam, lParam uintptr) uintptr {
		switch msg {
		case wmNCCalcSize:
			if customChrome && wParam != 0 {
				params := *(**ncCalcSizeParams)(unsafe.Pointer(&lParam))
				dpi := windowDPI(handle)
				fx, fy := customFrameMetrics(dpi)
				zoomed, _, _ := procIsZoomed.Call(handle)
				params.Rgrc[0] = calcCustomClientRect(params.Rgrc[0], fx, fy, zoomed != 0)
				return 0
			}
		case wmSize:
			if ready {
				if wParam == sizeMinimized {
					if !minimized {
						minimized = true
						procKillTimer.Call(handle, settleMemoryTimerID)
						// Hiding the controller stops Chromium's compositor/timers and releases GPU surfaces while minimized.
						_ = window.view.Hide()
						if !lowMemory {
							lowMemory = true
							window.Dispatch(func() {
								if ready && minimized && lowMemory {
									setWebViewMemoryUsageLow(window.view, true)
								}
							})
						}
						go trimProcessWorkingSet()
						procSetTimer.Call(handle, minTrimTimerID, minTrimDelayMS, 0)
					}
					return 0
				}
				if minimized {
					minimized = false
					procKillTimer.Call(handle, minTrimTimerID)
					if lowMemory {
						lowMemory = false
						window.Dispatch(func() {
							if ready && !minimized && !lowMemory {
								setWebViewMemoryUsageLow(window.view, false)
								window.view.Resize()
							}
						})
					}
					_ = window.view.Show()
				}
				window.view.Resize()
				if opts.OnMaximized != nil && (wParam == sizeRestored || wParam == sizeMaximized) {
					maxNow := wParam == sizeMaximized
					if !hasMaximizedState || maxNow != lastMaximized {
						hasMaximizedState = true
						lastMaximized = maxNow
						opts.OnMaximized(window, maxNow)
					}
				}
			}
			return 0
		case wmActivate:
			if ready && wParam&0xffff != 0 && !minimized && lowMemory {
				// Keep visible unfocused windows at NORMAL memory level so Chromium never evicts active tiles;
				// this branch only restores NORMAL as defense-in-depth if a window activates while still marked low.
				lowMemory = false
				window.Dispatch(func() {
					if ready && !minimized && !lowMemory {
						setWebViewMemoryUsageLow(window.view, false)
						window.view.Resize()
					}
				})
			}
		case wmTimer:
			if ready {
				switch wParam {
				case settleMemoryTimerID:
					procKillTimer.Call(handle, wParam)
					go trimProcessWorkingSet()
					return 0
				case minTrimTimerID:
					procKillTimer.Call(handle, wParam)
					if minimized {
						go trimProcessWorkingSet()
					}
					return 0
				}
			}
		case wmMove:
			if ready {
				_ = window.view.NotifyParentWindowPositionChanged()
			}
		case wmSetFocus:
			if ready {
				window.view.Focus()
			}
		case wmActivateRequest:
			if acceptActivation && opts.OnActivate != nil {
				if action, ok := decodeActivateRequest(wParam, lParam); ok {
					opts.OnActivate(action)
					return 1
				}
			}
			return 0
		case wmDispatch:
			if ready {
				window.drain()
			}
			return 0
		case wmGetMinMaxInfo:
			if opts.MinWidth > 0 {
				dpi := windowDPI(handle)
				addW, addH := frameExtras(style, customChrome, dpi)
				info := *(**minMaxInfo)(unsafe.Pointer(&lParam))
				info.MinTrackSize = point{scaled(opts.MinWidth, dpi) + addW, scaled(opts.MinHeight, dpi) + addH}
			}
			return 0
		case wmDpiChanged:
			// Windows suggests where the window should be at the new scale; include SWP_FRAMECHANGED so custom chrome updates cleanly.
			suggested := *(**rect)(unsafe.Pointer(&lParam))
			procSetWindowPos.Call(handle, 0, uintptr(suggested.Left), uintptr(suggested.Top),
				uintptr(suggested.Right-suggested.Left), uintptr(suggested.Bottom-suggested.Top), swpNoZOrder|swpNoActivate|swpFrameChanged)
			return 0
		case wmClose:
			procKillTimer.Call(handle, settleMemoryTimerID)
			procKillTimer.Call(handle, minTrimTimerID)
			if opts.OnClose != nil {
				w, h, max := window.LogicalBounds()
				opts.OnClose(w, h, max)
			}
		case wmDestroy:
			ready = false
			procKillTimer.Call(handle, settleMemoryTimerID)
			procKillTimer.Call(handle, minTrimTimerID)
			if window.dynBigIcon != 0 {
				procDestroyIcon.Call(window.dynBigIcon)
				window.dynBigIcon = 0
			}
			if window.dynSmallIcon != 0 {
				procDestroyIcon.Call(window.dynSmallIcon)
				window.dynSmallIcon = 0
			}
			if window.view != nil {
				window.view.ShuttingDown()
			}
			procPostQuitMessage.Call(0)
			return 0
		}
		result, _, _ := procDefWindowProcW.Call(handle, msg, wParam, lParam)
		return result
	})

	dpi, _, _ := procGetDpiForSystem.Call()
	if dpi == 0 {
		dpi = 96
	}
	bigIcon, smallIcon := createIcon(int(scaled(32, uint32(dpi)))), createIcon(int(scaled(16, uint32(dpi))))
	if bigIcon != 0 {
		defer procDestroyIcon.Call(bigIcon)
	}
	if smallIcon != 0 {
		defer procDestroyIcon.Call(smallIcon)
	}
	cursor, _, _ := procLoadCursorW.Call(0, idcArrow)
	brush, _, _ := procCreateSolidBrush.Call(colorRef(background))
	if brush != 0 {
		defer procDeleteObject.Call(brush)
	}
	name, _ := windows.UTF16PtrFromString(opts.ClassName)
	class := windowClass{Procedure: procedure, Instance: instance, Icon: bigIcon, Cursor: cursor, Background: brush, ClassName: name, SmallIcon: smallIcon}
	class.Size = uint32(unsafe.Sizeof(class))
	if atom, _, err := procRegisterClassExW.Call(uintptr(unsafe.Pointer(&class))); atom == 0 {
		return fmt.Errorf("注册 lgmon 窗口失败：%w", err)
	}
	defer procUnregisterClassW.Call(uintptr(unsafe.Pointer(name)), instance)

	area := workAreaFor(0)
	width, height := clampFrame(opts.Width, opts.Height, style, customChrome, uint32(dpi), area)
	x := area.Left + (area.Right-area.Left-width)/2
	y := area.Top + (area.Bottom-area.Top-height)/2
	title, _ := windows.UTF16PtrFromString(opts.Title)
	handle, _, err := procCreateWindowExW.Call(0, uintptr(unsafe.Pointer(name)), uintptr(unsafe.Pointer(title)), style,
		uintptr(x), uintptr(y), uintptr(width), uintptr(height), 0, 0, instance, 0)
	if handle == 0 {
		return fmt.Errorf("创建 lgmon 窗口失败：%w", err)
	}
	window.handle = handle
	procSendMessageW.Call(handle, wmSetIcon, 1, bigIcon)
	procSendMessageW.Call(handle, wmSetIcon, 0, smallIcon)
	applyTitlebarTheme(handle, dark, background, foreground, dwmwaColorDefault)
	if customChrome {
		applyCustomChromeFrame(handle)
	}
	// Show the parent window before Embed so WebView2 initializes IsVisible=true against the final
	// (restored or maximized) client bounds, painted in the theme-matched brush instead of white.
	showCmd := initialShowCommand(opts)
	procShowWindow.Call(handle, showCmd)
	procUpdateWindow.Call(handle)

	view := edge.NewChromium()
	window.view = view
	view.DataPath = opts.DataDir
	view.AdditionalBrowserArgs = webViewBrowserArgs()
	view.MessageCallback = func(text string, _ *edge.ICoreWebView2, _ *edge.ICoreWebView2WebMessageReceivedEventArgs) {
		if opts.OnMessage != nil {
			opts.OnMessage(window, text)
		}
	}
	if !view.Embed(handle) {
		// Leave no empty frame behind: the caller usually falls back to something else.
		procDestroyWindow.Call(handle)
		return ErrNoWebView
	}
	// Set the theme-matched WebView2 background before resizing/showing so the first frame never flashes white.
	view.SetBackgroundColour(background[0], background[1], background[2], 255)
	ready = true
	// Explicitly show the controller as defense-in-depth if the parent HWND was obscured or minimized during Embed.
	_ = view.Show()
	view.Resize()
	if settings, err := view.GetSettings(); err == nil {
		_ = settings.PutAreDefaultContextMenusEnabled(false)
		_ = settings.PutAreDevToolsEnabled(false)
		_ = settings.PutIsZoomControlEnabled(false)
		_ = settings.PutIsStatusBarEnabled(false)
		_ = settings.PutIsPinchZoomEnabled(false)
		_ = settings.PutIsSwipeNavigationEnabled(false)
	}
	if opts.Script != "" {
		view.Init(opts.Script)
	}
	if opts.HTML != "" {
		view.NavigateToString(opts.HTML)
	} else {
		view.Navigate(opts.URL)
	}
	// Shed cold one-time Go startup pages from the window host after the first page load settles.
	procSetTimer.Call(handle, settleMemoryTimerID, settleMemoryDelayMS, 0)
	if opts.OnReady != nil {
		opts.OnReady(window)
	}
	acceptActivation = true
	window.drain()

	var next message
	for {
		got, _, _ := procGetMessageW.Call(uintptr(unsafe.Pointer(&next)), 0, 0, 0)
		if int32(got) <= 0 {
			return nil
		}
		procTranslateMessage.Call(uintptr(unsafe.Pointer(&next)))
		procDispatchMessageW.Call(uintptr(unsafe.Pointer(&next)))
	}
}

type bitmapHeader struct {
	Size                        uint32
	Width, Height               int32
	Planes, BitCount            uint16
	Compression, SizeImage      uint32
	XPerMeter, YPerMeter        int32
	ColorsUsed, ColorsImportant uint32
}

type iconInfo struct {
	IsIcon             int32
	HotspotX, HotspotY uint32
	Mask, Color        uintptr
}

// createIcon draws lgmon's default mark into a 32-bit icon, so the window and taskbar show it without a resource file.
func createIcon(size int) uintptr {
	return createIconColored(size, markTile, markBar)
}

// createIconColored draws lgmon's mark in the given accent tile and bar colors into a 32-bit Win32 HICON.
func createIconColored(size int, tileRGB, barRGB [3]uint8) uintptr {
	if size < 16 {
		size = 16
	}
	header := bitmapHeader{Width: int32(size), Height: -int32(size), Planes: 1, BitCount: 32}
	header.Size = uint32(unsafe.Sizeof(header))
	var bits unsafe.Pointer
	color, _, _ := procCreateDIBSection.Call(0, uintptr(unsafe.Pointer(&header)), 0, uintptr(unsafe.Pointer(&bits)), 0, 0)
	if color == 0 || bits == nil {
		return 0
	}
	defer procDeleteObject.Call(color)
	pixels := DrawMarkColored(size, tileRGB, barRGB)
	target := unsafe.Slice((*byte)(bits), size*size*4)
	for index := 0; index < size*size; index++ {
		target[index*4+0] = pixels[index*4+2]
		target[index*4+1] = pixels[index*4+1]
		target[index*4+2] = pixels[index*4+0]
		target[index*4+3] = pixels[index*4+3]
	}
	// The alpha channel decides what shows; the mask only has to exist.
	mask := make([]byte, ((size+15)/16*2)*size)
	monochrome, _, _ := procCreateBitmap.Call(uintptr(size), uintptr(size), 1, 1, uintptr(unsafe.Pointer(&mask[0])))
	if monochrome != 0 {
		defer procDeleteObject.Call(monochrome)
	}
	info := iconInfo{IsIcon: 1, Mask: monochrome, Color: color}
	icon, _, _ := procCreateIconIndirect.Call(uintptr(unsafe.Pointer(&info)))
	return icon
}

const webViewCacheCapBytes = 16 * 1024 * 1024

// PruneWebViewCacheIfStale runs PruneWebViewCache at most once per interval using a stamp file in dataDir.
func PruneWebViewCacheIfStale(dataDir string, interval time.Duration) {
	if dataDir == "" {
		return
	}
	stamp := filepath.Join(filepath.Clean(dataDir), ".prune-stamp")
	if info, err := os.Stat(stamp); err == nil && time.Since(info.ModTime()) < interval {
		return
	}
	PruneWebViewCache(dataDir)
	_ = os.WriteFile(stamp, []byte("ok"), 0o600)
}

// PruneWebViewCache removes previously downloaded unused Chromium component directories, old crash
// dumps, regenerable GPU shader caches, and oversized WebView2 caches under dataDir\EBWebView
// without touching cookies, Local Storage, or session state.
func PruneWebViewCache(dataDir string) {
	if dataDir == "" {
		return
	}
	eb := filepath.Join(filepath.Clean(dataDir), "EBWebView")
	if info, err := os.Stat(eb); err != nil || !info.IsDir() {
		return
	}
	for _, rel := range []string{
		"WidevineCdm",
		"component_crx_cache",
		"Subresource Filter",
		"Speech Recognition",
		"BrowserMetrics",
		"OnDeviceHeadSuggestModel",
		"OptimizationHints",
		"ZxcvbnData",
		"GrShaderCache",
		"GraphiteDawnCache",
		"ShaderCache",
		filepath.Join("Crashpad", "reports"),
	} {
		_ = os.RemoveAll(filepath.Join(eb, rel))
	}
	for _, rel := range []string{
		filepath.Join("Default", "Code Cache"),
		filepath.Join("Default", "GPUCache"),
		filepath.Join("Default", "DawnWebGPUCache"),
		filepath.Join("Default", "DawnGraphiteCache"),
	} {
		full := filepath.Join(eb, rel)
		if dirSizeBytes(full) > webViewCacheCapBytes {
			_ = os.RemoveAll(full)
		}
	}
}

func dirSizeBytes(root string) int64 {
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
