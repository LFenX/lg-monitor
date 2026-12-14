//go:build windows

// Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor

package winsvc

import (
	"context"
	"fmt"
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"sync"
	"time"

	"github.com/LFenX/lg-monitor/internal/secrets"

	"golang.org/x/sys/windows"
	"golang.org/x/sys/windows/svc"
	"golang.org/x/sys/windows/svc/eventlog"
)

type Runtime struct {
	Logger   *slog.Logger
	Ready    func()
	Identity string
}

func IsService() (bool, error) { return svc.IsWindowsService() }

type serviceEvents struct {
	log    *eventlog.Log
	logger *slog.Logger
}

func (e serviceEvents) Info(message string) error {
	e.logger.Info(message)
	return e.log.Info(1, message)
}
func (e serviceEvents) Error(message string) error {
	e.logger.Error(message)
	return e.log.Error(2, message)
}

type nativeReporter struct{ changes chan<- svc.Status }

func (r nativeReporter) Report(status RuntimeStatus) error {
	state := svc.StartPending
	accepts := svc.Accepted(0)
	switch status.State {
	case Running:
		state, accepts = svc.Running, svc.AcceptStop|svc.AcceptShutdown
	case StopPending:
		state = svc.StopPending
	}
	r.changes <- svc.Status{State: state, Accepts: accepts, CheckPoint: status.CheckPoint, WaitHint: uint32(status.WaitHint / time.Millisecond)}
	return nil
}

type nativeHost struct {
	ctx      context.Context
	run      func(context.Context, Runtime) error
	logger   *slog.Logger
	events   Events
	identity string
	err      error
}

func (h *nativeHost) Execute(_ []string, requests <-chan svc.ChangeRequest, changes chan<- svc.Status) (bool, uint32) {
	controls := make(chan Control, 1)
	finished := make(chan struct{})
	defer close(finished)
	go func() {
		defer close(controls)
		for {
			select {
			case <-finished:
				return
			case request, open := <-requests:
				if !open {
					return
				}
				var control Control
				switch request.Cmd {
				case svc.Stop:
					control = ControlStop
				case svc.Shutdown:
					control = ControlShutdown
				case svc.Interrogate:
					control = ControlInterrogate
				default:
					continue
				}
				select {
				case controls <- control:
				case <-finished:
					return
				}
			}
		}
	}()
	h.err = Supervise(h.ctx, HostOptions{Requests: controls, Reporter: nativeReporter{changes}, Events: h.events, Run: func(ctx context.Context, ready func()) error {
		var once sync.Once
		return h.run(ctx, Runtime{Logger: h.logger, Identity: h.identity, Ready: func() { once.Do(ready) }})
	}})
	if h.err != nil {
		return true, 1
	}
	return false, 0
}

func RunService(ctx context.Context, home string, level slog.Level, run func(context.Context, Runtime) error) error {
	user, err := windows.GetCurrentProcessToken().GetTokenUser()
	if err != nil {
		return fmt.Errorf("读取服务账户身份失败：%w", err)
	}
	if !user.User.Sid.IsWellKnown(windows.WinLocalSystemSid) {
		return fmt.Errorf("lgmon 服务必须以 LocalSystem 运行，请重新安装服务")
	}
	eventLog, err := eventlog.Open(Name)
	if err != nil {
		return fmt.Errorf("打开 lgmon 事件日志来源失败，请重新安装服务：%w", err)
	}
	defer eventLog.Close()
	logger, file, err := openServiceLog(home, level)
	if err != nil {
		return err
	}
	defer file.Close()
	previousLogger := slog.Default()
	slog.SetDefault(logger)
	defer slog.SetDefault(previousLogger)
	// Connect to SCM promptly first, then validate/protect paths inside the supervised runner so
	// large data directories never stall StartServiceCtrlDispatcher during Windows boot.
	wrappedRun := func(runCtx context.Context, rt Runtime) error {
		executable, execErr := os.Executable()
		if execErr == nil {
			execErr = prepareServicePaths(secrets.NativePathPolicy(), executable, home)
		}
		if execErr != nil {
			_ = eventLog.Error(2, "Service refused unsafe paths; reinstall with lgmon install: "+execErr.Error())
			return fmt.Errorf("服务路径权限检查失败，请以管理员身份运行 lgmon install 重新安装：%w", execErr)
		}
		origReady := rt.Ready
		rt.Ready = func() {
			if origReady != nil {
				origReady()
			}
			// Upgrade pre-existing services to Delayed Auto-Start in the background for future reboots.
			go func() { _ = EnsureDelayedAutoStart() }()
			go func() { _ = EnsureUsersMayStart() }()
		}
		return run(runCtx, rt)
	}
	host := &nativeHost{ctx: ctx, run: wrappedRun, logger: logger, events: serviceEvents{eventLog, logger}, identity: "LocalSystem"}
	if err := svc.Run(Name, host); err != nil {
		_ = host.events.Error("Service dispatcher failed: " + err.Error())
		return fmt.Errorf("运行 Windows 服务宿主失败：%w", err)
	}
	return host.err
}

const (
	serviceLogMaxBytes  = 10 * 1024 * 1024
	serviceLogKeepBytes = 2 * 1024 * 1024
)

// rotatingLogFile wraps the service log file so continuous runs trim oversized logs in-place
// without requiring a service restart.
type rotatingLogFile struct {
	mu           sync.Mutex
	path         string
	file         *os.File
	written      int64
	lastTrimFail time.Time
	closed       bool
}

func openRotatingLogFile(logPath string) (*rotatingLogFile, error) {
	trimLogFileIfOversized(logPath)
	file, err := os.OpenFile(logPath, os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o600)
	if err != nil {
		return nil, err
	}
	var size int64
	if info, err := file.Stat(); err == nil {
		size = info.Size()
	}
	return &rotatingLogFile{path: logPath, file: file, written: size}, nil
}

func (l *rotatingLogFile) Write(p []byte) (int, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.closed {
		return 0, os.ErrClosed
	}
	if l.file == nil {
		reopened, openErr := os.OpenFile(l.path, os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o600)
		if openErr != nil {
			return 0, openErr
		}
		l.file = reopened
		if info, statErr := reopened.Stat(); statErr == nil {
			l.written = info.Size()
		} else {
			l.written = 0
		}
	}
	n, err := l.file.Write(p)
	l.written += int64(n)
	if err == nil && l.written > serviceLogMaxBytes && (l.lastTrimFail.IsZero() || time.Since(l.lastTrimFail) >= time.Minute) {
		_ = l.file.Close()
		l.file = nil
		if !trimLogFileIfOversized(l.path) {
			l.lastTrimFail = time.Now()
		} else {
			l.lastTrimFail = time.Time{}
		}
		reopened, openErr := os.OpenFile(l.path, os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o600)
		if openErr == nil {
			l.file = reopened
			if info, statErr := reopened.Stat(); statErr == nil {
				l.written = info.Size()
			} else {
				l.written = 0
			}
		}
	}
	return n, err
}

func (l *rotatingLogFile) Close() error {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.closed = true
	if l.file == nil {
		return nil
	}
	err := l.file.Close()
	l.file = nil
	return err
}

func trimLogFileIfOversized(logPath string) bool {
	info, err := os.Stat(logPath)
	if err != nil || info.Size() <= serviceLogMaxBytes {
		return true
	}
	file, err := os.Open(logPath)
	if err != nil {
		return false
	}
	offset := info.Size() - serviceLogKeepBytes
	if offset < 0 {
		offset = 0
	}
	tail := make([]byte, info.Size()-offset)
	n, readErr := file.ReadAt(tail, offset)
	_ = file.Close()
	if readErr != nil && n == 0 {
		return false
	}
	tail = tail[:n]
	for i, b := range tail {
		if b == '\n' && i+1 < len(tail) {
			tail = tail[i+1:]
			break
		}
	}
	// Write the retained tail to a temp file and atomically swap it into place to avoid mid-write corruption.
	tmpPath := logPath + ".trim.tmp"
	if err := os.WriteFile(tmpPath, tail, 0o600); err != nil {
		_ = os.Remove(tmpPath)
		return false
	}
	if err := os.Rename(tmpPath, logPath); err != nil {
		_ = os.Remove(tmpPath)
		return false
	}
	return true
}

func openServiceLog(home string, level slog.Level) (*slog.Logger, io.Closer, error) {
	directory := filepath.Join(home, "logs")
	if err := os.MkdirAll(directory, 0o700); err != nil {
		return nil, nil, fmt.Errorf("创建服务日志目录失败：%w", err)
	}
	logPath := filepath.Join(directory, "lgmon.log")
	file, err := openRotatingLogFile(logPath)
	if err != nil {
		return nil, nil, fmt.Errorf("打开服务日志失败：%w", err)
	}
	logger := slog.New(slog.NewJSONHandler(file, &slog.HandlerOptions{Level: level, ReplaceAttr: func(_ []string, attr slog.Attr) slog.Attr {
		if attr.Key == slog.TimeKey && attr.Value.Kind() == slog.KindTime {
			return slog.Int64(slog.TimeKey, attr.Value.Time().UnixMilli())
		}
		return attr
	}}))
	return logger, file, nil
}
