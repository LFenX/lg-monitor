// Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor

package app

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"os"
	"path/filepath"
	"slices"
	"time"

	"github.com/LFenX/lg-monitor/internal/androidrt"
	"github.com/LFenX/lg-monitor/internal/collector"
	"github.com/LFenX/lg-monitor/internal/config"
	"github.com/LFenX/lg-monitor/internal/feishu"
	"github.com/LFenX/lg-monitor/internal/notify"
	"github.com/LFenX/lg-monitor/internal/secrets"
	"github.com/LFenX/lg-monitor/internal/store"
)

type HostSource interface {
	Hostname(context.Context) (string, error)
}

type nativeHost struct{}

func (nativeHost) Hostname(context.Context) (string, error) {
	if name := androidrt.Hostname(); name != "" {
		return name, nil
	}
	return os.Hostname()
}

// PortKeeper keeps Windows from giving lgmon's ports away.
type PortKeeper interface {
	Keep(ctx context.Context, tcp, udp []int) error
}

type LocalOptions struct {
	Home, Version         string
	Role, Listen, Monitor string
	NewClient             ClientFactory
	NewWebhook            WebhookFactory
	NewJSONWebhook        JSONWebhookFactory
	NewActionStream       feishu.ActionStreamFactory
	OperationPolicy       collector.OperationPolicySource
	ServiceRestarter      collector.ServiceRestartExecutor
	ProcessEvents         collector.ProcessEventSource
	Toast                 notify.ToastClient
	Now                   func() time.Time
	Logger                *slog.Logger
	Host                  HostSource
	Notice                func(string) error
	Ready                 func()
	ServiceIdentity       string
	HTTPNetwork           HTTPNetwork
	HTTPReady             func(string)
	TeamReady             func(string)
	// Firewall opens the LAN sharing ports while sharing is on; only the real lgmon run sets it, so tests
	// never change this computer's firewall.
	Firewall LANFirewall
	// Ports registers lgmon's ports with Windows before they are bound; only the real service sets it.
	Ports              PortKeeper
	TrayReady          func(TrayBackend)
	NoTray             bool
	AllowRestart       bool
	Paths              secrets.PathPolicy
	collectorResources collectorResourceSource
	// minimumAlertDuration lets process-level tests check delivery without the production one-minute window.
	minimumAlertDuration *time.Duration
}

func RunLocal(ctx context.Context, opts LocalOptions) (runErr error) {
	if opts.Now == nil {
		opts.Now = time.Now
	}
	if opts.Logger == nil {
		opts.Logger = slog.Default()
	}
	if opts.Host == nil {
		opts.Host = nativeHost{}
	}
	if ctx.Err() != nil {
		return nil
	}
	if opts.Role == "collector" {
		resources := opts.collectorResources
		if resources == nil {
			resources = nativeCollectorResources{}
		}
		lease, err := resources.Acquire()
		if err != nil {
			return err
		}
		defer func() { runErr = errors.Join(runErr, lease.Close()) }()
		return runCollectorNode(ctx, opts)
	}
	if opts.Role != "" && opts.Role != "both" && opts.Role != "monitor" {
		return fmt.Errorf("运行角色必须是 both、collector 或 monitor")
	}
	directory := filepath.Join(opts.Home, "config")
	manager, err := config.NewManager(config.FSLoader{FS: os.DirFS(directory)}, opts.Logger)
	if err != nil {
		return err
	}
	if len(manager.Snapshot().Notifiers) == 0 && opts.Notice != nil {
		if err := opts.Notice("尚未配置飞书通知渠道，请运行 lgmon feishu setup 完成飞书接入"); err != nil {
			return fmt.Errorf("输出飞书接入提示失败：%w", err)
		}
	}
	id, err := (collector.FileIDStore{Home: opts.Home}).LoadOrCreate()
	if err != nil {
		return err
	}
	hostname, err := opts.Host.Hostname(ctx)
	if err != nil {
		return fmt.Errorf("读取本机名称失败：%w", err)
	}
	vault, err := secrets.New(opts.Home, opts.Logger)
	if err != nil {
		return err
	}
	if opts.Paths == nil {
		opts.Paths = secrets.NativePathPolicy()
	}
	dataPath, err := filepath.Abs(filepath.Join(opts.Home, "data"))
	if err != nil {
		return fmt.Errorf("解析认证数据目录失败：%w", err)
	}
	// When running as the Windows LocalSystem service, RunService already protected the full home tree.
	if opts.ServiceIdentity != "LocalSystem" {
		if err := opts.Paths.ProtectTree(dataPath, false); err != nil {
			return fmt.Errorf("保护认证数据目录失败：%w", err)
		}
	}
	watcher, err := config.NewFileWatcher(directory)
	if err != nil {
		return err
	}
	defer watcher.Close()
	db, err := store.Open(ctx, store.Options{Path: filepath.Join(opts.Home, "data", "lgmon.db"), Now: opts.Now, Logger: opts.Logger, Retention: manager.Snapshot().Settings.Retention})
	if err != nil {
		return err
	}
	defer func() {
		if err := db.Close(); err != nil && runErr == nil {
			runErr = err
		}
	}()
	if opts.NewClient == nil {
		opts.NewClient = func(app config.FeishuApp, secret []byte) (feishu.Client, error) {
			return feishu.NewClient(app, secret, feishu.Options{Now: opts.Now, Logger: opts.Logger})
		}
	}
	err = runMonitorNode(ctx, opts, id, hostname, manager, watcher, db, vault)
	// Stopping while still starting up interrupts whatever step it is at; that is a clean stop, not a failure.
	if ctx.Err() != nil && onlyCanceled(err) {
		return nil
	}
	return err
}

func onlyCanceled(err error) bool {
	if joined, ok := err.(interface{ Unwrap() []error }); ok {
		return !slices.ContainsFunc(joined.Unwrap(), func(item error) bool { return !onlyCanceled(item) })
	}
	return errors.Is(err, context.Canceled)
}
