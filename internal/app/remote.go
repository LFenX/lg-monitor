// Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor

package app

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"os"
	"path/filepath"
	"runtime"
	"sync"
	"sync/atomic"

	"github.com/LFenX/lg-monitor/internal/androidrt"
	"github.com/LFenX/lg-monitor/internal/api"
	"github.com/LFenX/lg-monitor/internal/cloud"
	"github.com/LFenX/lg-monitor/internal/collector"
	"github.com/LFenX/lg-monitor/internal/config"
	"github.com/LFenX/lg-monitor/internal/license"
	"github.com/LFenX/lg-monitor/internal/ports"
	"github.com/LFenX/lg-monitor/internal/secrets"
	"github.com/LFenX/lg-monitor/internal/store"
	"github.com/LFenX/lg-monitor/internal/transport"
	"github.com/LFenX/lg-monitor/internal/winsvc"
	"google.golang.org/grpc"
)

func runMonitorNode(parent context.Context, opts LocalOptions, id, hostname string, manager *config.Manager, watcher config.ChangeSource, db *store.Store, vault secrets.Store) (retErr error) {
	// Close db last (after HTTP, OTLP, background tasks, and read-only Views) so the final WAL TRUNCATE succeeds cleanly.
	defer func() {
		if err := db.Close(); err != nil {
			retErr = errors.Join(retErr, err)
		}
	}()
	address := opts.Listen
	if address == "" {
		address = ":7443"
	}
	settings := manager.Snapshot().Settings
	moves := &portMoves{configured: []int{ports.Number(address), ports.Number(settings.HTTPAddress()), ports.Number(settings.TeamAddress())}}
	if opts.Ports != nil {
		if err := opts.Ports.Keep(parent, moves.configured, []int{transport.LANDiscoveryPort}); err != nil {
			opts.Logger.Warn("Windows refused to keep lgmon's ports; trying again on the next start", "error", err)
		}
	}
	listener, err := ports.Listen(parent, address, NativeHTTPNetwork{}.Listen)
	if err != nil {
		return fmt.Errorf("监听采集连接失败：%w", err)
	}
	defer listener.Close()
	moves.note(address, listener.Addr(), opts.Logger)
	state := transport.FileState{Home: opts.Home}
	authority, err := transport.NewAuthority(parent, transport.AuthorityOptions{Keys: vault, State: state, SANs: transport.NativeSANs{}, Now: opts.Now})
	if err != nil {
		return err
	}
	pairing, err := transport.OpenPairDB(parent, filepath.Join(opts.Home, "data", "pairing.db"))
	if err != nil {
		return err
	}
	defer pairing.Close()
	localAddress := listener.Addr().(*net.TCPAddr)
	localIP := localAddress.IP.String()
	if localAddress.IP.IsUnspecified() {
		localIP = "127.0.0.1"
	}
	endpoint := net.JoinHostPort(localIP, fmt.Sprint(localAddress.Port))
	endpointData, err := json.Marshal(struct {
		Address string `json:"address"`
	}{Address: endpoint})
	if err != nil {
		return fmt.Errorf("编码监控器本机地址失败：%w", err)
	}
	if err := state.Save(parent, "endpoint", endpointData, true); err != nil {
		return err
	}
	var identity *transport.ClientIdentity
	if opts.Role != "monitor" {
		identity, err = transport.SelfPair(parent, authority, pairing, state, id, hostname, endpoint)
		if err != nil {
			return err
		}
	}
	ctx, cancel := context.WithCancel(parent)
	defer cancel()
	receiver, server := transport.NewSecureServer(authority, pairing, func(ctx context.Context, hello transport.Hello) error {
		at := opts.Now().UnixMilli()
		if err := db.RegisterCollector(ctx, store.CollectorRecord{ID: hello.CollectorID, Hostname: hello.Hostname, Version: hello.Version, FirstSeen: at, LastSeen: at}); err != nil {
			return err
		}
		if hello.ClockKnown {
			return db.SetClockOffset(ctx, hello.CollectorID, hello.ClockOffsetMS)
		}
		return nil
	}, db.LastCommitted)
	receiver.SetConfigDelivery(transport.ConfigDelivery{Source: manager, Logger: opts.Logger})
	receiver.SetHeartbeat(func(ctx context.Context, hello transport.Hello) error {
		return db.HeartbeatWithClock(ctx, hello.CollectorID, hello.Cache, hello.ClockKnown, hello.ClockOffsetMS)
	})
	if opts.ServiceIdentity == "LocalSystem" {
		receiver.SetServiceTest(serviceTestHandler(opts, manager, db, vault))
	}
	defer receiver.Close()
	queries, err := store.OpenRuleQueries(ctx, filepath.Join(opts.Home, "data", "lgmon.db"))
	if err != nil {
		return err
	}
	defer queries.Close()
	view, err := store.OpenViewWithClock(ctx, filepath.Join(opts.Home, "data", "lgmon.db"), opts.Now)
	if err != nil {
		return err
	}
	defer view.Close()
	sqlView, err := store.OpenViewWithClock(ctx, filepath.Join(opts.Home, "data", "lgmon.db"), opts.Now)
	if err != nil {
		return err
	}
	defer sqlView.Close()
	// One page asks for several endpoints at once; loose index scans finish in milliseconds,
	// so compact reader pools stay fast without reserving dozens of megabytes of SQLite caches.
	view.AllowReaders(ctx, 3)
	// Panels of a page run their queries side by side; QueryParams spawns an ephemeral reader on burst overflow.
	sqlView.AllowReaders(ctx, apiReaders)
	presence := pairedPresence{pairs: pairing, db: db, read: view, link: receiver, now: opts.Now, startedAt: opts.Now().UnixMilli()}
	authDB, err := store.OpenAuthDB(ctx, filepath.Join(opts.Home, "data", "auth.db"), opts.Now)
	if err != nil {
		return err
	}
	defer authDB.Close()
	teams, err := NewTeamManager(TeamOptions{Config: manager, Repository: authDB, Authority: authority, Queries: sqlView, Keys: vault, Now: opts.Now, Firewall: opts.Firewall})
	if err != nil {
		return err
	}
	// The account exists from the first start after installing, before anyone opens a page.
	if _, err := teams.EnsureProfile(ctx); err != nil {
		opts.Logger.Warn("Profile was not created", "error", err)
	}
	teamNode, err := NewTeamNode(ctx, teams, opts.HTTPNetwork, opts.Logger, opts.TeamReady)
	if err != nil {
		return err
	}
	defer teamNode.Close()
	receiver.SetTeamAdmin(teams.AdminRPC)
	editor, err := config.NewEditor(config.DirectoryDocuments{Path: filepath.Join(opts.Home, "config")}, manager)
	if err != nil {
		return err
	}
	broker := api.NewBroker()
	defer broker.Close()
	cardActions, err := NewCardActions(CardActionOptions{Config: manager, Store: db, Keys: vault, Now: opts.Now, Logger: opts.Logger, NewStream: opts.NewActionStream, OnAction: func(result store.CardActionResult) {
		if err := broker.Publish("cardAction", result); err != nil {
			opts.Logger.Warn("Card action live event was not published")
		}
	}})
	if err != nil {
		return err
	}
	actionCtx, stopActions := context.WithCancel(ctx)
	actionsDone := make(chan struct{})
	go func() {
		defer close(actionsDone)
		if err := cardActions.Run(actionCtx); err != nil {
			opts.Logger.Error("Card action listener stopped")
		}
	}()
	defer func() { stopActions(); <-actionsDone }()
	operations, err := NewOperationManager(ctx, db, receiver)
	if err != nil {
		return err
	}
	// The beta gate only asks for a key in a release built with it; it checks the key every half hour.
	// On Linux and Android there is no Windows setup.ini, so every non-dev release build counts as installed.
	// On Windows, setup.ini remains valid even if the user later migrated their data home directory.
	metadata, found := winsvc.ReadSetupMetadata(filepath.Dir(executablePath()))
	installed := opts.Version != "dev" && (runtime.GOOS != "windows" || found)
	receipt := ""
	if found && opts.Version != "dev" {
		receipt = metadata.DownloadReceipt
	}
	gate := license.NewManager(license.Options{Home: opts.Home, Name: teams.lanName, Version: opts.Version, Now: opts.Now, Installed: installed, Receipt: receipt})
	cloudMgr := cloud.NewManager(cloud.Options{
		Home:    opts.Home,
		Version: opts.Version,
		Secrets: vault,
		Now:     opts.Now,
		Logger:  opts.Logger,
		OnChange: func() {
			_ = broker.Publish("cloudSync", map[string]any{"ts": opts.Now().UnixMilli()})
		},
	})
	var restartFn func(context.Context) (string, error)
	if opts.AllowRestart {
		restartFn = func(context.Context) (string, error) {
			return launchRestartHelper(opts.ServiceIdentity, cancel)
		}
	}
	var trayAddress atomic.Value
	openUpdateWindow := func(ctx context.Context, action string) error {
		address, _ := trayAddress.Load().(string)
		if address == "" {
			return fmt.Errorf("监控器的看板地址尚未就绪，请稍后重试")
		}
		return launchUpdateWindow(ctx, address, action)
	}
	backend, err := NewAPIBackend(APIBackendOptions{License: gate, Cloud: cloudMgr, Config: manager, Editor: editor, Read: view, SQL: sqlView, Write: db, Collectors: presence, Processes: receiver, ServiceSwitch: receiver, Secrets: vault, NewClient: opts.NewClient, NewWebhook: opts.NewWebhook, NewJSONWebhook: opts.NewJSONWebhook, Toast: opts.Toast, Now: opts.Now, Version: opts.Version, Logger: opts.Logger, Teams: teams, CardActions: cardActions, Operations: operations, Metrics: view, Home: absolutePath(opts.Home), Executable: executablePath(), Personal: secrets.Personal(), ServiceIdentity: opts.ServiceIdentity, Restart: restartFn, OpenUpdateWindow: openUpdateWindow, PanelURL: func() string { address, _ := trayAddress.Load().(string); return address }, PortNotice: moves.notice, Events: broker})
	if err != nil {
		return err
	}
	var bgWG sync.WaitGroup
	gate.SetUsage(backend.UsageSnapshot)
	bgWG.Add(3)
	go func() { defer bgWG.Done(); gate.Run(ctx) }()
	go func() { defer bgWG.Done(); backend.runStorageHousekeeping(ctx) }()
	cloudMgr.SetProvider(backend)
	go func() { defer bgWG.Done(); cloudMgr.Run(ctx) }()
	defer func() {
		cancel()
		bgWG.Wait()
		backend.background.Wait()
		backend.Close()
	}()
	teams.SetLANBoards(backend)
	teams.SetLANAssistant(backend)
	watchRuleErrorEvents(ctx, backend, manager, db.RuleErrorChanges(), broker, opts.Logger)
	exportCtx, stopExports := context.WithCancel(ctx)
	exportsDone := make(chan error, 1)
	go func() {
		exportsDone <- RunOTLPExports(exportCtx, OTLPExportOptions{Config: manager, Source: view, Secrets: vault, MonitorID: id, Version: opts.Version, Now: opts.Now, Logger: opts.Logger})
	}()
	defer func() {
		stopExports()
		if err := <-exportsDone; err != nil {
			opts.Logger.Error("OTLP export worker stopped")
		}
	}()
	var trayOnce sync.Once
	httpNode, err := NewHTTPNode(ctx, HTTPNodeOptions{Config: manager, Network: opts.HTTPNetwork, Tokens: api.TokenLookupFunc(func(ctx context.Context, hash [32]byte) (api.Principal, bool, error) {
		row, found, err := authDB.Authenticate(ctx, hash[:])
		return api.Principal{Name: row.Name, Scope: api.Scope(row.Scope)}, found, err
	}), Version: opts.Version, Entropy: rand.Reader, Actions: backend.Actions(), Assistant: backend.AssistantChat, Broker: broker, Now: opts.Now, Logger: opts.Logger, Personal: secrets.Personal(), JobKeys: authDB, LANKeys: authDB, Home: opts.Home, LangFile: filepath.Join(opts.Home, "data", "ui-lang"), AppearanceFile: filepath.Join(opts.Home, "data", "ui-appearance.json"), StatsFile: filepath.Join(opts.Home, "data", "github-stats.json"), Moved: func(configured string, actual net.Addr) {
		moves.note(configured, actual, opts.Logger)
		teams.panelPort.Store(int32(ports.Number(actual.String())))
		teams.notify()
	}, Ready: func(address string) {
		trayAddress.Store(listenerURL(address))
		if opts.HTTPReady != nil {
			opts.HTTPReady(address)
		}
		if opts.TrayReady != nil {
			trayOnce.Do(func() {
				opts.TrayReady(localTray{read: view, write: db, events: broker, reveal: broker.RevealBoard, now: opts.Now, address: func() string { return trayAddress.Load().(string) }})
			})
		}
	}})
	if err != nil {
		return err
	}
	defer func() { httpNode.Close(); _ = httpNode.Wait() }()
	bgWG.Add(1)
	go func() {
		defer bgWG.Done()
		backend.RunRemoteAssistantWorker(ctx, httpNode.LocalAssistantToolbox)
	}()
	httpDone := make(chan error, 1)
	go func() {
		err := httpNode.Wait()
		httpDone <- err
		if err != nil {
			cancel()
		}
	}()
	events := newAPIEvents(broker, opts.Logger)
	events.SetOnChange(cloudMgr.NotifyChange)
	runtime, err := NewRuntime(RuntimeOptions{ID: id, Hostname: hostname, Version: opts.Version, Config: manager, Watcher: watcher, Store: db, Queries: queries,
		Source: receiver, Secrets: vault, NewClient: opts.NewClient, NewWebhook: opts.NewWebhook, NewJSONWebhook: opts.NewJSONWebhook, Toast: opts.Toast, Now: opts.Now, Logger: opts.Logger,
		Collectors: presence, Ready: opts.Ready, Observer: events, CardActions: cardActions,
		MinimumAlertDuration: opts.minimumAlertDuration, KeepStoreOpen: true})
	if err != nil {
		return err
	}
	served, stopped := make(chan error, 1), make(chan struct{})
	go func() { served <- server.Serve(listener); cancel() }()
	go func() {
		defer close(stopped)
		<-ctx.Done()
		server.Stop()
		receiver.Close()
	}()
	localDone := make(chan error, 1)
	if identity != nil {
		if appliedSeq, seqErr := db.LastCommitted(ctx, id); seqErr == nil {
			if healed, healErr := alignLocalOutboxWithMonitor(ctx, opts.Home, id, appliedSeq); healErr != nil {
				opts.Logger.Warn("Local outbox watermark alignment failed", "error", healErr)
			} else if healed {
				opts.Logger.Info("Aligned local outbox watermark with monitor offset", "collectorId", id, "appliedSeq", appliedSeq)
			}
		}
		go func() {
			err := runEmbeddedCollector(ctx, opts, id, hostname, identity, func(box *transport.Outbox) {
				if box == nil {
					backend.SetOutboxCompactor(nil)
					return
				}
				backend.SetOutboxCompactor(box.CompactNow)
			})
			if err != nil {
				opts.Logger.Error("Local collector stopped; monitor continues accepting remote collectors")
			}
			localDone <- err
		}()
	} else {
		localDone <- nil
	}
	opts.Logger.Info("Collector listener uses mTLS; pairing requires a one-time code and CA fingerprint", "listen", listener.Addr().String())
	runErr := runtime.Run(ctx)
	cancel()
	httpErr := <-httpDone
	<-stopped
	serveErr := <-served
	localErr := <-localDone
	if errors.Is(serveErr, grpc.ErrServerStopped) {
		serveErr = nil
	}
	if parent.Err() != nil {
		localErr = nil
	}
	return errors.Join(runErr, serveErr, localErr, httpErr)
}

func runCollectorNode(parent context.Context, opts LocalOptions) error {
	vault, err := secrets.New(opts.Home, opts.Logger)
	if err != nil {
		return err
	}
	identity, identityErr := transport.LoadClient(parent, transport.FileState{Home: opts.Home}, vault, opts.Now)
	if identityErr != nil {
		opts.Logger.Warn("Default monitor identity unavailable", "error", identityErr)
	}
	if identity != nil && opts.Monitor != "" {
		identity.Monitor = opts.Monitor
	}
	id, err := (collector.FileIDStore{Home: opts.Home}).LoadOrCreate()
	if err != nil {
		return err
	}
	if identity != nil && id != identity.ID {
		opts.Logger.Error("Default monitor collector identity mismatch")
		identity = nil
	}
	hostname, err := opts.Host.Hostname(parent)
	if err != nil {
		return fmt.Errorf("读取采集主机名失败：%w", err)
	}
	runErr := runEmbeddedCollector(parent, opts, id, hostname, identity, nil)
	if parent.Err() != nil {
		return nil
	}
	return runErr
}

func runEmbeddedCollector(ctx context.Context, opts LocalOptions, id, hostname string, identity *transport.ClientIdentity, onOutbox func(*transport.Outbox)) (runErr error) {
	settings, err := config.LoadSettings(os.DirFS(filepath.Join(opts.Home, "config")))
	if err != nil {
		return err
	}
	vault, err := secrets.New(opts.Home, opts.Logger)
	if err != nil {
		return err
	}
	links := []collectorMonitorLink{}
	if identity != nil {
		links = append(links, collectorMonitorLink{Identity: identity, AllowOperations: true})
	}
	for _, monitor := range settings.CollectorMonitors {
		if !monitor.IsEnabled() {
			continue
		}
		paired, err := transport.LoadClient(ctx, transport.FileState{Home: opts.Home, Monitor: monitor.ID}, vault, opts.Now)
		if err != nil || paired.ID != id {
			opts.Logger.Error("Monitor identity unavailable; other monitors continue", "monitor", monitor.ID, "error", err)
			continue
		}
		links = append(links, collectorMonitorLink{Name: monitor.ID, Identity: paired, AllowOperations: monitor.AllowOperations})
	}
	if len(links) == 0 {
		return fmt.Errorf("没有可用的已配对监控器，请检查 pair monitors 并配对后重启采集器")
	}
	var ready sync.Once
	readyCallback := opts.Ready
	opts.Ready = func() {
		ready.Do(func() {
			if readyCallback != nil {
				readyCallback()
			}
		})
	}
	// Only Windows collectors declare InventoryCapability; emitting inventory error snapshots on
	// non-Windows causes the monitor to reject the batch with InvalidArgument and stall the outbox.
	var inventory collector.InventorySource
	if runtime.GOOS == "windows" {
		inventory, err = inventorySource(ctx, vault)
		if err != nil {
			opts.Logger.Warn("Inventory key unavailable; ordinary collection continues")
			inventory = unavailableInventory{}
		}
	}
	sources := newCollectorSources(opts.Now, opts.Logger, inventory)
	return superviseCollectorMonitors(ctx, links, opts.Logger, func(ctx context.Context, link collectorMonitorLink) error {
		localOpts := opts
		name := link.Name
		if name == "" {
			name = "default"
		}
		localOpts.Logger = opts.Logger.With("monitor", name)
		var linkOutbox func(*transport.Outbox)
		if link.Name == "" {
			linkOutbox = onOutbox
		}
		return runCollectorPipeline(ctx, localOpts, id, hostname, link, settings, sources, linkOutbox)
	}, transportWait)
}

func runCollectorPipeline(ctx context.Context, opts LocalOptions, id, hostname string, link collectorMonitorLink, settings config.Settings, sources *collectorSources, onOutbox func(*transport.Outbox)) (runErr error) {
	dataDirectory, err := transport.MonitorDataDirectory(opts.Home, link.Name)
	if err != nil {
		return err
	}
	processEventsEnabled, err := settings.ProcessEvents.Enabled()
	if err != nil {
		return err
	}
	var processEvents collector.ProcessEventSource
	if processEventsEnabled && !androidrt.IsAndroid() {
		processEvents = opts.ProcessEvents
		if processEvents == nil {
			processEvents = collector.NewProcessEventSource(opts.Now)
		}
		invalidating := invalidatingProcessEvents{source: processEvents, sources: sources}
		if live, ok := processEvents.(collector.LiveProcessEventSource); ok {
			processEvents = invalidatingLiveProcessEvents{invalidatingProcessEvents: invalidating, live: live}
		} else {
			processEvents = invalidating
		}
	} else {
		opts.Logger.Info("Process events disabled; using interval sampling")
	}
	inventoryInterval, err := settings.Inventory.EffectiveInterval()
	if err != nil {
		return err
	}
	periods, err := settings.Collection.Effective()
	if err != nil {
		return err
	}
	maxBytes, err := settings.Cache.MaxBytes()
	if err != nil {
		return err
	}
	box, err := transport.OpenOutbox(ctx, transport.OutboxOptions{Path: filepath.Join(dataDirectory, "outbox.db"), CollectorID: id, Now: opts.Now, MaxBytes: maxBytes, Logger: opts.Logger})
	if err != nil {
		return err
	}
	if onOutbox != nil {
		onOutbox(box)
		defer onOutbox(nil)
	}
	defer func() { runErr = errors.Join(runErr, box.Close()) }()
	manager, err := transport.NewCachedTargets(ctx, transport.FileTargetCache{Home: opts.Home, Monitor: link.Name}, opts.Logger)
	if err != nil {
		return err
	}
	snapshots := &collector.SnapshotCache{}
	processes := sources.processes
	directories := sources.processes
	paths := opts.Paths
	if paths == nil {
		paths = secrets.NativePathPolicy()
	}
	journal, err := transport.NewOperationJournal(transport.OperationJournalOptions{Path: filepath.Join(dataDirectory, "operations.db"), CollectorID: id, Paths: paths, Now: opts.Now})
	if err != nil {
		return err
	}
	policy := opts.OperationPolicy
	if policy == nil {
		policy = collector.DiskOperationPolicy{Home: opts.Home, Identity: opts.ServiceIdentity, Paths: paths, Program: collector.NativeOperationProgram{}}
	}
	if !link.AllowOperations {
		policy = disabledMonitorOperations{}
	}
	restarter := opts.ServiceRestarter
	if restarter == nil {
		restarter = collector.RestrictedServiceRestarter{Manager: collector.NativeRestartServices{}}
	}
	operations, err := collector.NewServiceOperations(collector.ServiceOperationsOptions{Policy: policy, Executor: restarter, Journal: journal, Now: opts.Now, Lifetime: ctx})
	if err != nil {
		return err
	}
	defer operations.Close()
	delivery, err := transport.NewDelivery(transport.DeliveryOptions{Outbox: box, Identity: link.Identity, Hostname: hostname, Version: opts.Version, Logger: opts.Logger, Config: manager, Processes: transport.SnapshotResponder{Snapshots: snapshots, Directories: directories}, ServiceSwitch: collector.ServiceSwitchReader{Settings: settings.ServiceSwitch, Files: collector.NativeServiceSwitchFiles{}, Now: opts.Now}, Operations: operations, RealignOnDivergence: true})
	if err != nil {
		return err
	}
	workCtx, cancel := context.WithCancel(ctx)
	defer cancel()
	prober := collector.NewProberForHome(opts.Home, hostname, opts.Now)
	defer prober.Close()
	var (
		containers collector.ContainerSource
		services   collector.ServiceSource
		eventLogs  collector.EventLogSource
	)
	if !androidrt.IsAndroid() {
		containers = &collector.DockerCLI{Now: opts.Now}
		services = sources.services
		eventLogs = collector.NewEventLogSource(opts.Logger)
	}
	local, err := NewCollector(CollectorOptions{ID: id, Config: manager, Processes: processes, ProcessEvents: processEvents, Ports: sources.ports, Metrics: sources.metrics, Containers: containers, Services: services, EventLogs: eventLogs, JobFiles: collector.NativeJobFiles{}, Inventory: sources.inventorySource(), InventoryInterval: inventoryInterval, Interval: periods.Target, ProcessInterval: periods.Process, SystemInterval: periods.System, ServiceInterval: periods.Service, Snapshots: snapshots, Probes: prober, Sink: box, Now: opts.Now, Logger: opts.Logger})
	if err != nil {
		return err
	}
	delivered := make(chan error, 1)
	go func() {
		err := delivery.Run(workCtx)
		delivered <- err
		if err != nil {
			cancel()
		}
	}()
	if opts.Role == "collector" && opts.Ready != nil {
		opts.Ready()
	}
	err = local.Run(workCtx)
	cancel()
	deliveryErr := <-delivered
	if ctx.Err() != nil {
		return nil
	}
	return errors.Join(err, deliveryErr)
}
