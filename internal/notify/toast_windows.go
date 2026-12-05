//go:build windows

// Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor

package notify

import (
	"context"
	"encoding/base64"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"unsafe"

	"github.com/LFenX/lg-monitor/internal/desktop"
	"golang.org/x/sys/windows"
)

type toastSystem interface {
	CurrentSession() (uint32, error)
	ActiveSessions() ([]uint32, error)
	Run(context.Context, uint32, string) (uint32, error)
}

type windowsToast struct {
	system toastSystem
	busy   func() bool
}
type windowsToastSystem struct{}

// Win32 SDK: ProcThreadAttributeValue(13, FALSE, TRUE, FALSE).
const procThreadAttributeJobList = 0x0002000d

var (
	shell32DLL              = windows.NewLazySystemDLL("shell32.dll")
	procQueryUserNotifyStat = shell32DLL.NewProc("SHQueryUserNotificationState")
)

// userSessionBusy returns true when the interactive desktop is in full-screen/game/presentation mode
// or Windows quiet mode, so alerts quietly land in Action Center instead of interrupting with a banner.
func userSessionBusy() bool {
	if err := procQueryUserNotifyStat.Find(); err != nil {
		return false
	}
	var state uint32
	hr, _, _ := procQueryUserNotifyStat.Call(uintptr(unsafe.Pointer(&state)))
	if hr != 0 {
		return false
	}
	// QUNS_BUSY=2, QUNS_RUNNING_D3D_FULL_SCREEN=3, QUNS_PRESENTATION_MODE=4, QUNS_QUIET_TIME=6.
	return state == 2 || state == 3 || state == 4 || state == 6
}

func nativeToastPlatform() ToastPlatform {
	return windowsToast{system: windowsToastSystem{}, busy: userSessionBusy}
}

func (p windowsToast) Deliver(ctx context.Context, content []byte) (ToastResult, error) {
	return p.DeliverRich(ctx, ToastPayload{XML: content, Tone: "brand"})
}

func (p windowsToast) DeliverRich(ctx context.Context, payload ToastPayload) (ToastResult, error) {
	if err := ctx.Err(); err != nil {
		return ToastResult{}, fmt.Errorf("Windows 通知已取消：%w", err)
	}
	session, err := p.system.CurrentSession()
	if err != nil {
		return ToastResult{Skipped: true, Reason: "无法确定 Windows 登录会话"}, nil
	}
	if session == 0 {
		sessions, err := p.system.ActiveSessions()
		if err != nil || len(sessions) == 0 {
			return ToastResult{Skipped: true, Reason: "没有可用的 Windows 交互登录会话"}, nil
		}
		session = sessions[0]
		if session == 0 {
			return ToastResult{Skipped: true, Reason: "不能在 Windows 服务的会话零中显示通知"}, nil
		}
	} else if !payload.SuppressPopup && p.busy != nil && p.busy() {
		payload.SuppressPopup = true
	}
	exit, err := p.system.Run(ctx, session, toastScriptWithPayload(payload))
	if err != nil {
		if ctx.Err() != nil {
			return ToastResult{}, fmt.Errorf("Windows 通知已取消或超时：%w", errors.Join(ctx.Err(), err))
		}
		return ToastResult{Skipped: true, Reason: "无法以登录用户身份提交 Windows 通知，请检查会话权限和 Windows PowerShell"}, nil
	}
	switch exit {
	case 0:
		return ToastResult{}, nil
	case 2:
		return ToastResult{Skipped: true, Reason: "Windows 通知被系统设置禁用"}, nil
	case 4:
		return ToastResult{Skipped: true, Reason: "Windows 通知内容解析失败"}, nil
	case 5:
		return ToastResult{Skipped: true, Reason: "当前系统不支持 Windows 通知接口"}, nil
	default:
		return ToastResult{Skipped: true, Reason: "Windows 通知提交失败，请检查 Windows 通知权限"}, nil
	}
}

func toastScript(content []byte) string {
	return toastScriptWithPayload(ToastPayload{XML: content, Tone: "brand"})
}

func toastScriptWithPayload(payload ToastPayload) string {
	brandFile, brandB64 := toastIconSpec("brand")
	toneFile, toneB64 := toastIconSpec(payload.Tone)
	tag := sanitizeToastKey(payload.Tag, 64)
	group := sanitizeToastKey(payload.Group, 64)
	if group == "" && tag != "" {
		group = "lgmon"
	}
	var b strings.Builder
	// Only base64-encoded XML and fixed PNG icon bytes enter the script; alert text never becomes PowerShell code.
	b.WriteString("$ErrorActionPreference = 'Stop'\ntry {\n")
	b.WriteString("    $appId = 'lg-monitor'\n")
	b.WriteString("    $iconDir = Join-Path $env:LOCALAPPDATA 'lg-monitor\\icons'\n")
	b.WriteString("    if (-not (Test-Path -LiteralPath $iconDir)) { [void][IO.Directory]::CreateDirectory($iconDir) }\n")
	b.WriteString("    $brandPath = Join-Path $iconDir '" + brandFile + "'\n")
	b.WriteString("    if (-not (Test-Path -LiteralPath $brandPath)) { [IO.File]::WriteAllBytes($brandPath, [Convert]::FromBase64String('" + brandB64 + "')) }\n")
	if toneFile != brandFile {
		b.WriteString("    $tonePath = Join-Path $iconDir '" + toneFile + "'\n")
		b.WriteString("    if (-not (Test-Path -LiteralPath $tonePath)) { [IO.File]::WriteAllBytes($tonePath, [Convert]::FromBase64String('" + toneB64 + "')) }\n")
	} else {
		b.WriteString("    $tonePath = $brandPath\n")
	}
	b.WriteString("    $key = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey('Software\\Classes\\AppUserModelId\\' + $appId)\n")
	b.WriteString("    try {\n")
	b.WriteString("        if ($key.GetValue('DisplayName') -ne 'lgmon') { $key.SetValue('DisplayName', 'lgmon', [Microsoft.Win32.RegistryValueKind]::String) }\n")
	b.WriteString("        if ($key.GetValue('IconUri') -ne $brandPath) { $key.SetValue('IconUri', $brandPath, [Microsoft.Win32.RegistryValueKind]::String) }\n")
	b.WriteString("        if ($key.GetValue('IconBackgroundColor') -ne '00000000') { $key.SetValue('IconBackgroundColor', '00000000', [Microsoft.Win32.RegistryValueKind]::String) }\n")
	b.WriteString("        if ($null -ne $key.GetValue('CustomActivator')) { $key.DeleteValue('CustomActivator', $false) }\n")
	b.WriteString("    } finally { $key.Dispose() }\n")
	b.WriteString("    try {\n")
	b.WriteString("        [Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null\n")
	b.WriteString("        [Windows.UI.Notifications.ToastNotification, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null\n")
	b.WriteString("        [Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime] | Out-Null\n")
	b.WriteString("    } catch { exit 5 }\n")
	b.WriteString("    $rawXml = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('" + base64.StdEncoding.EncodeToString(payload.XML) + "'))\n")
	b.WriteString("    $logoUri = [Uri]::new($tonePath).AbsoluteUri\n")
	b.WriteString("    $rawXml = $rawXml.Replace('" + toastLogoPlaceholder + "', [Security.SecurityElement]::Escape($logoUri))\n")
	b.WriteString("    $document = New-Object Windows.Data.Xml.Dom.XmlDocument\n")
	b.WriteString("    try { $document.LoadXml($rawXml) } catch { exit 4 }\n")
	b.WriteString("    $notifier = [Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier($appId)\n")
	b.WriteString("    if ([int]$notifier.Setting -ne 0) { exit 2 }\n")
	b.WriteString("    $toast = [Windows.UI.Notifications.ToastNotification]::new($document)\n")
	if tag != "" {
		b.WriteString("    $toast.Tag = '" + tag + "'\n")
	}
	if group != "" {
		b.WriteString("    $toast.Group = '" + group + "'\n")
	}
	if payload.SuppressPopup {
		b.WriteString("    $toast.SuppressPopup = $true\n")
	}
	if payload.ExpireSeconds > 0 {
		b.WriteString("    $toast.ExpirationTime = [DateTimeOffset]::Now.AddSeconds(" + strconv.Itoa(payload.ExpireSeconds) + ")\n")
	}
	b.WriteString("    $notifier.Show($toast)\n")
	b.WriteString("    exit 0\n")
	b.WriteString("} catch { exit 3 }\n")
	return b.String()
}

func (windowsToastSystem) CurrentSession() (uint32, error) {
	var session uint32
	err := windows.ProcessIdToSessionId(uint32(os.Getpid()), &session)
	return session, err
}

func (windowsToastSystem) ActiveSessions() ([]uint32, error) {
	return desktop.ActiveSessions()
}

func (s windowsToastSystem) Run(ctx context.Context, session uint32, script string) (uint32, error) {
	if err := ctx.Err(); err != nil {
		return 0, err
	}
	if session == 0 {
		return 0, fmt.Errorf("Windows 通知不能在服务会话零运行")
	}
	current, err := s.CurrentSession()
	if err != nil {
		return 0, err
	}
	var token windows.Token
	var environment *uint16
	if session != current {
		if current != 0 || session == 0 {
			return 0, fmt.Errorf("Windows 通知不能切换到其他用户会话")
		}
		if err := windows.WTSQueryUserToken(session, &token); err != nil {
			return 0, fmt.Errorf("取得登录用户令牌失败：%w", err)
		}
		defer token.Close()
		if err := windows.CreateEnvironmentBlock(&environment, token, false); err != nil {
			return 0, fmt.Errorf("创建登录用户环境失败：%w", err)
		}
		defer windows.DestroyEnvironmentBlock(environment)
	}
	system, err := windows.GetSystemDirectory()
	if err != nil {
		return 0, err
	}
	shell := filepath.Join(system, "WindowsPowerShell", "v1.0", "powershell.exe")
	executable, err := windows.UTF16PtrFromString(shell)
	if err != nil {
		return 0, err
	}
	// Win32 hides the helper; -WindowStyle waits for a console in a headless process.
	line, err := windows.UTF16PtrFromString(windows.ComposeCommandLine([]string{shell, "-NoProfile", "-NonInteractive", "-Command", script}))
	if err != nil {
		return 0, err
	}
	desktop, _ := windows.UTF16PtrFromString(`winsta0\default`)
	directory, err := windows.UTF16PtrFromString(system)
	if err != nil {
		return 0, err
	}
	job, err := windows.CreateJobObject(nil, nil)
	if err != nil {
		return 0, err
	}
	defer windows.CloseHandle(job)
	var limits windows.JOBOBJECT_EXTENDED_LIMIT_INFORMATION
	limits.BasicLimitInformation.LimitFlags = windows.JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
	if _, err := windows.SetInformationJobObject(job, windows.JobObjectExtendedLimitInformation, uintptr(unsafe.Pointer(&limits)), uint32(unsafe.Sizeof(limits))); err != nil {
		return 0, err
	}
	count := uint32(1)
	if token == 0 {
		count++
	}
	attributes, err := windows.NewProcThreadAttributeList(count)
	if err != nil {
		return 0, err
	}
	jobs := []windows.Handle{job}
	var handles []windows.Handle
	defer func() {
		attributes.Delete()
		runtime.KeepAlive(jobs)
		runtime.KeepAlive(handles)
	}()
	if err := attributes.Update(procThreadAttributeJobList, unsafe.Pointer(&jobs[0]), unsafe.Sizeof(jobs[0])); err != nil {
		return 0, err
	}
	startup := windows.StartupInfoEx{StartupInfo: windows.StartupInfo{Cb: uint32(unsafe.Sizeof(windows.StartupInfoEx{})), Desktop: desktop, Flags: windows.STARTF_USESHOWWINDOW, ShowWindow: windows.SW_HIDE}, ProcThreadAttributeList: attributes.List()}
	flags := uint32(windows.CREATE_NEW_CONSOLE | windows.CREATE_UNICODE_ENVIRONMENT | windows.EXTENDED_STARTUPINFO_PRESENT)
	if token == 0 {
		startup.Desktop = nil
		input, err := os.OpenFile(os.DevNull, os.O_RDWR, 0)
		if err != nil {
			return 0, err
		}
		defer input.Close()
		handles = []windows.Handle{windows.Handle(input.Fd())}
		if err := windows.SetHandleInformation(handles[0], windows.HANDLE_FLAG_INHERIT, windows.HANDLE_FLAG_INHERIT); err != nil {
			return 0, err
		}
		if err := attributes.Update(windows.PROC_THREAD_ATTRIBUTE_HANDLE_LIST, unsafe.Pointer(&handles[0]), uintptr(len(handles))*unsafe.Sizeof(handles[0])); err != nil {
			return 0, err
		}
		startup.Flags |= windows.STARTF_USESTDHANDLES
		startup.StdInput, startup.StdOutput, startup.StdErr = handles[0], handles[0], handles[0]
		flags = uint32(windows.CREATE_NO_WINDOW | windows.CREATE_UNICODE_ENVIRONMENT | windows.EXTENDED_STARTUPINFO_PRESENT)
	}
	var process windows.ProcessInformation
	if token == 0 {
		err = windows.CreateProcess(executable, line, nil, nil, true, flags, nil, directory, &startup.StartupInfo, &process)
	} else {
		err = windows.CreateProcessAsUser(token, executable, line, nil, nil, false, flags, environment, directory, &startup.StartupInfo, &process)
	}
	if err != nil {
		return 0, fmt.Errorf("创建 Windows 通知辅助进程失败：%w", err)
	}
	defer func() {
		_ = windows.TerminateJobObject(job, 1)
		_ = windows.TerminateProcess(process.Process, 1)
		_, _ = windows.WaitForSingleObject(process.Process, windows.INFINITE)
		_ = windows.CloseHandle(process.Process)
		_ = windows.CloseHandle(process.Thread)
	}()
	done := make(chan struct{})
	stop := context.AfterFunc(ctx, func() {
		defer close(done)
		if err := windows.TerminateJobObject(job, 1); err != nil {
			_ = windows.TerminateProcess(process.Process, 1)
		}
	})
	defer func() {
		if !stop() {
			<-done
		}
	}()
	if err := ctx.Err(); err != nil {
		return 0, err
	}
	if _, err := windows.WaitForSingleObject(process.Process, windows.INFINITE); err != nil {
		return 0, err
	}
	var exit uint32
	if err := windows.GetExitCodeProcess(process.Process, &exit); err != nil {
		return 0, err
	}
	if err := ctx.Err(); err != nil {
		return 0, err
	}
	return exit, nil
}
