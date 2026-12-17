// Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor

//go:build windows

package codex

import (
	"context"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"syscall"
	"unicode/utf16"
	"unsafe"

	"github.com/LFenX/lg-monitor/internal/desktop"
	"golang.org/x/sys/windows"
)

const procThreadAttributeJobList = 0x0002000d

type processHandle struct {
	stdin  io.WriteCloser
	stdout io.ReadCloser
	stderr io.ReadCloser

	job     windows.Handle
	process windows.Handle
	once    sync.Once
}

func (p *processHandle) Stdin() io.WriteCloser { return p.stdin }
func (p *processHandle) Stdout() io.ReadCloser { return p.stdout }
func (p *processHandle) Stderr() io.ReadCloser { return p.stderr }

func (p *processHandle) Wait() error {
	if p.process == 0 {
		return nil
	}
	_, err := windows.WaitForSingleObject(p.process, windows.INFINITE)
	if err != nil {
		return err
	}
	var code uint32
	if err := windows.GetExitCodeProcess(p.process, &code); err != nil {
		return err
	}
	if code != 0 {
		return fmt.Errorf("codex exited with code %d", code)
	}
	return nil
}

func (p *processHandle) Close() {
	p.once.Do(func() {
		if p.stdin != nil {
			_ = p.stdin.Close()
		}
		if p.job != 0 {
			_ = windows.TerminateJobObject(p.job, 1)
			_ = windows.CloseHandle(p.job)
			p.job = 0
		}
		if p.process != 0 {
			_ = windows.TerminateProcess(p.process, 1)
			_, _ = windows.WaitForSingleObject(p.process, 2000)
			_ = windows.CloseHandle(p.process)
			p.process = 0
		}
		if p.stdout != nil {
			_ = p.stdout.Close()
		}
		if p.stderr != nil {
			_ = p.stderr.Close()
		}
	})
}

func spawnCodexProcess(ctx context.Context, inv ResolvedInvocation, args []string, cfg LaunchConfig) (*processHandle, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	fullArgs := make([]string, 0, 1+len(inv.PrefixArgs)+len(args))
	fullArgs = append(fullArgs, inv.Executable)
	fullArgs = append(fullArgs, inv.PrefixArgs...)
	fullArgs = append(fullArgs, args...)

	workDir := DiscoverWorkDir(cfg.WorkDir, cfg.CodexHome)
	if _, err := os.Stat(workDir); err != nil {
		workDir = filepath.Dir(inv.Executable)
	}

	// When lgmon runs as a Windows Service (LocalSystem), prefer launching Codex inside the active
	// desktop user's session so Codex inherits the user's exact profile, WindowsApps access, and proxy.
	if desktop.NoDesktop() {
		if handle, err := spawnAsActiveUser(inv.Executable, fullArgs, workDir, cfg); err == nil {
			return handle, nil
		}
	}
	return spawnDirectWindows(inv.Executable, fullArgs, workDir, cfg)
}

func spawnAsActiveUser(executable string, argv []string, workDir string, cfg LaunchConfig) (*processHandle, error) {
	sessions, err := desktop.ActiveSessions()
	if err != nil || len(sessions) == 0 {
		return nil, fmt.Errorf("no active desktop user session")
	}
	var token windows.Token
	if err := windows.WTSQueryUserToken(sessions[0], &token); err != nil {
		return nil, err
	}
	defer token.Close()

	var envBlock *uint16
	if err := windows.CreateEnvironmentBlock(&envBlock, token, false); err != nil {
		return nil, err
	}
	defer windows.DestroyEnvironmentBlock(envBlock)

	baseEnv := parseUnicodeEnvBlock(envBlock)
	mergedEnv := buildEnvSlice(baseEnv, executable, cfg)
	return spawnWindowsWithToken(token, executable, argv, workDir, mergedEnv)
}

func spawnDirectWindows(executable string, argv []string, workDir string, cfg LaunchConfig) (*processHandle, error) {
	mergedEnv := buildEnvSlice(os.Environ(), executable, cfg)
	return spawnWindowsWithToken(0, executable, argv, workDir, mergedEnv)
}

func spawnWindowsWithToken(token windows.Token, executable string, argv []string, workDir string, env []string) (*processHandle, error) {
	inR, inW, err := os.Pipe()
	if err != nil {
		return nil, err
	}
	outR, outW, err := os.Pipe()
	if err != nil {
		inR.Close()
		inW.Close()
		return nil, err
	}
	errR, errW, err := os.Pipe()
	if err != nil {
		inR.Close()
		inW.Close()
		outR.Close()
		outW.Close()
		return nil, err
	}
	closeAll := func() {
		inR.Close()
		inW.Close()
		outR.Close()
		outW.Close()
		errR.Close()
		errW.Close()
	}

	childHandles := []windows.Handle{windows.Handle(inR.Fd()), windows.Handle(outW.Fd()), windows.Handle(errW.Fd())}
	for _, h := range childHandles {
		if err := windows.SetHandleInformation(h, windows.HANDLE_FLAG_INHERIT, windows.HANDLE_FLAG_INHERIT); err != nil {
			closeAll()
			return nil, fmt.Errorf("配置子进程管道继承失败：%w", err)
		}
	}

	job, err := windows.CreateJobObject(nil, nil)
	if err != nil {
		closeAll()
		return nil, fmt.Errorf("创建进程作业组失败：%w", err)
	}
	var limits windows.JOBOBJECT_EXTENDED_LIMIT_INFORMATION
	limits.BasicLimitInformation.LimitFlags = windows.JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
	if _, err := windows.SetInformationJobObject(job, windows.JobObjectExtendedLimitInformation, uintptr(unsafe.Pointer(&limits)), uint32(unsafe.Sizeof(limits))); err != nil {
		_ = windows.CloseHandle(job)
		closeAll()
		return nil, fmt.Errorf("配置进程作业组失败：%w", err)
	}

	attributes, err := windows.NewProcThreadAttributeList(2)
	if err != nil {
		_ = windows.CloseHandle(job)
		closeAll()
		return nil, fmt.Errorf("创建进程属性表失败：%w", err)
	}
	jobs := []windows.Handle{job}
	defer func() {
		attributes.Delete()
		runtime.KeepAlive(jobs)
		runtime.KeepAlive(childHandles)
	}()
	if err := attributes.Update(procThreadAttributeJobList, unsafe.Pointer(&jobs[0]), unsafe.Sizeof(jobs[0])); err != nil {
		_ = windows.CloseHandle(job)
		closeAll()
		return nil, err
	}
	if err := attributes.Update(windows.PROC_THREAD_ATTRIBUTE_HANDLE_LIST, unsafe.Pointer(&childHandles[0]), uintptr(len(childHandles))*unsafe.Sizeof(childHandles[0])); err != nil {
		_ = windows.CloseHandle(job)
		closeAll()
		return nil, err
	}

	exePtr, err := windows.UTF16PtrFromString(executable)
	if err != nil {
		_ = windows.CloseHandle(job)
		closeAll()
		return nil, err
	}
	cmdLinePtr, err := windows.UTF16PtrFromString(windows.ComposeCommandLine(argv))
	if err != nil {
		_ = windows.CloseHandle(job)
		closeAll()
		return nil, err
	}
	dirPtr, err := windows.UTF16PtrFromString(workDir)
	if err != nil {
		_ = windows.CloseHandle(job)
		closeAll()
		return nil, err
	}
	envUTF16 := encodeUnicodeEnvBlock(env)
	defer runtime.KeepAlive(envUTF16)

	startup := windows.StartupInfoEx{
		StartupInfo: windows.StartupInfo{
			Cb:         uint32(unsafe.Sizeof(windows.StartupInfoEx{})),
			Flags:      windows.STARTF_USESTDHANDLES | windows.STARTF_USESHOWWINDOW,
			ShowWindow: windows.SW_HIDE,
			StdInput:   childHandles[0],
			StdOutput:  childHandles[1],
			StdErr:     childHandles[2],
		},
		ProcThreadAttributeList: attributes.List(),
	}
	flags := uint32(windows.CREATE_NO_WINDOW | windows.CREATE_UNICODE_ENVIRONMENT | windows.EXTENDED_STARTUPINFO_PRESENT)

	var proc windows.ProcessInformation
	if token != 0 {
		err = windows.CreateProcessAsUser(token, exePtr, cmdLinePtr, nil, nil, true, flags, &envUTF16[0], dirPtr, &startup.StartupInfo, &proc)
	} else {
		err = windows.CreateProcess(exePtr, cmdLinePtr, nil, nil, true, flags, &envUTF16[0], dirPtr, &startup.StartupInfo, &proc)
	}
	// Close child ends in parent regardless of success.
	inR.Close()
	outW.Close()
	errW.Close()
	if err != nil {
		_ = windows.CloseHandle(job)
		inW.Close()
		outR.Close()
		errR.Close()
		return nil, fmt.Errorf("启动本机 Codex 失败：%w", err)
	}
	_ = windows.CloseHandle(proc.Thread)
	return &processHandle{
		stdin:   inW,
		stdout:  outR,
		stderr:  errR,
		job:     job,
		process: proc.Process,
	}, nil
}

func buildEnvSlice(base []string, executable string, cfg LaunchConfig) []string {
	entries := map[string]string{}
	keys := map[string]string{}
	set := func(k, v string) {
		low := strings.ToLower(k)
		if existing, ok := keys[low]; ok {
			delete(entries, existing)
		}
		keys[low] = k
		entries[k] = v
	}
	get := func(k string) string {
		if existing, ok := keys[strings.ToLower(k)]; ok {
			return entries[existing]
		}
		return ""
	}
	for _, kv := range base {
		k, v, ok := strings.Cut(kv, "=")
		if !ok || k == "" {
			continue
		}
		set(k, v)
	}
	if home := strings.TrimSpace(cfg.CodexHome); home != "" {
		set("CODEX_HOME", home)
		parent := filepath.Dir(filepath.Clean(home))
		if strings.Contains(strings.ToLower(get("USERPROFILE")), "systemprofile") || get("USERPROFILE") == "" {
			set("USERPROFILE", parent)
			set("HOME", parent)
		}
		if strings.Contains(strings.ToLower(get("LOCALAPPDATA")), "systemprofile") || get("LOCALAPPDATA") == "" {
			set("LOCALAPPDATA", filepath.Join(parent, "AppData", "Local"))
		}
	}
	if curCLI := strings.TrimSpace(get("CODEX_CLI_PATH")); curCLI != "" {
		if !isRegularFile(curCLI) || (IsManagedVersionedPath(curCLI) && codeModeHostExecutable(curCLI) == "") {
			set("CODEX_CLI_PATH", executable)
		}
	}
	if proxy := strings.TrimSpace(cfg.Proxy); proxy != "" {
		set("HTTPS_PROXY", proxy)
		set("HTTP_PROXY", proxy)
	}
	// Ensure executable's directory is on PATH.
	exeDir := filepath.Dir(executable)
	if exeDir != "" {
		curPath := get("PATH")
		if !strings.Contains(strings.ToLower(curPath), strings.ToLower(exeDir)) {
			if curPath == "" {
				set("PATH", exeDir)
			} else {
				set("PATH", exeDir+";"+curPath)
			}
		}
	}
	set("NO_COLOR", "1")
	out := make([]string, 0, len(entries))
	for k, v := range entries {
		out = append(out, k+"="+v)
	}
	return out
}

func parseUnicodeEnvBlock(block *uint16) []string {
	if block == nil {
		return nil
	}
	var out []string
	cur := unsafe.Pointer(block)
	for {
		s := windows.UTF16PtrToString((*uint16)(cur))
		if s == "" {
			break
		}
		out = append(out, s)
		cur = unsafe.Add(cur, uintptr(len(utf16.Encode([]rune(s)))+1)*unsafe.Sizeof(uint16(0)))
	}
	return out
}

func encodeUnicodeEnvBlock(env []string) []uint16 {
	var out []uint16
	for _, item := range env {
		if strings.ContainsRune(item, 0) {
			continue
		}
		u, err := syscall.UTF16FromString(item)
		if err != nil {
			continue
		}
		out = append(out, u...)
	}
	out = append(out, 0)
	if len(out) == 1 {
		out = append(out, 0)
	}
	return out
}
