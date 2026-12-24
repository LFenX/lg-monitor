// Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor

package app

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"log/slog"
	"net/http"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/LFenX/lg-monitor/internal/api"
	"github.com/LFenX/lg-monitor/internal/cloud"
	"github.com/LFenX/lg-monitor/internal/codex"
	"github.com/LFenX/lg-monitor/internal/collector"
	"github.com/LFenX/lg-monitor/internal/config"
	"github.com/LFenX/lg-monitor/internal/feishu"
	"github.com/LFenX/lg-monitor/internal/feishu/setup"
	"github.com/LFenX/lg-monitor/internal/license"
	"github.com/LFenX/lg-monitor/internal/notify"
	"github.com/LFenX/lg-monitor/internal/notify/cards"
	"github.com/LFenX/lg-monitor/internal/rules"
	"github.com/LFenX/lg-monitor/internal/store"
)

var teamOrLANOps = func() map[api.Operation]bool {
	ops := make(map[api.Operation]bool)
	for _, route := range api.TeamRoutes() {
		ops[route.ID] = true
	}
	for _, route := range api.LANRoutes() {
		ops[route.ID] = true
	}
	return ops
}()

type flightCall[V any] struct {
	done    chan struct{}
	cancel  context.CancelFunc
	waiters int
	value   V
	err     error
}

// flightGroup coalesces concurrent identical work by key while canceling the underlying call
// immediately if every waiting caller cancels its context.
type flightGroup[K comparable, V any] struct {
	mu    sync.Mutex
	calls map[K]*flightCall[V]
}

func (g *flightGroup[K, V]) Do(ctx context.Context, key K, timeout time.Duration, fn func(context.Context) (V, error)) (V, error) {
	if err := ctx.Err(); err != nil {
		var zero V
		return zero, err
	}
	g.mu.Lock()
	if call, ok := g.calls[key]; ok {
		call.waiters++
		g.mu.Unlock()
		return g.await(ctx, key, call)
	}
	if g.calls == nil {
		g.calls = make(map[K]*flightCall[V])
	}
	fctx := context.WithoutCancel(ctx)
	var cancel context.CancelFunc
	if timeout > 0 {
		fctx, cancel = context.WithTimeout(fctx, timeout)
	} else {
		fctx, cancel = context.WithCancel(fctx)
	}
	call := &flightCall[V]{done: make(chan struct{}), cancel: cancel, waiters: 1}
	g.calls[key] = call
	g.mu.Unlock()

	go func() {
		defer func() {
			if rec := recover(); rec != nil {
				call.err = fmt.Errorf("singleflight panic: %v", rec)
			}
			cancel()
			g.mu.Lock()
			if g.calls[key] == call {
				delete(g.calls, key)
			}
			g.mu.Unlock()
			close(call.done)
		}()
		call.value, call.err = fn(fctx)
	}()

	return g.await(ctx, key, call)
}

func (g *flightGroup[K, V]) await(ctx context.Context, key K, call *flightCall[V]) (V, error) {
	select {
	case <-call.done:
		return call.value, call.err
	case <-ctx.Done():
		var cancel context.CancelFunc
		g.mu.Lock()
		call.waiters--
		if call.waiters == 0 {
			if g.calls[key] == call {
				delete(g.calls, key)
			}
			cancel = call.cancel
		}
		g.mu.Unlock()
		if cancel != nil {
			cancel()
		}
		var zero V
		return zero, ctx.Err()
	}
}

const readCacheTTL = 1500 * time.Millisecond

type cachedSlice[T any] struct {
	mu     sync.Mutex
	at     time.Time
	ver    uint64
	items  []T
	flight flightGroup[uint64, []T]
}

func (c *cachedSlice[T]) clear() {
	c.mu.Lock()
	c.at, c.items = time.Time{}, nil
	c.mu.Unlock()
}

func (c *cachedSlice[T]) get(ctx context.Context, now func() time.Time, curVer func() uint64, load func(context.Context) ([]T, error)) ([]T, error) {
	ver := curVer()
	ts := now()
	c.mu.Lock()
	if c.items != nil && c.ver == ver {
		if age := ts.Sub(c.at); age > 0 && age < readCacheTTL {
			hit := slices.Clone(c.items)
			c.mu.Unlock()
			return hit, nil
		}
	}
	c.mu.Unlock()
	res, err := c.flight.Do(ctx, ver, 15*time.Second, func(fctx context.Context) ([]T, error) {
		ts := now()
		c.mu.Lock()
		if c.items != nil && c.ver == ver {
			if age := ts.Sub(c.at); age > 0 && age < readCacheTTL {
				hit := slices.Clone(c.items)
				c.mu.Unlock()
				return hit, nil
			}
		}
		c.mu.Unlock()
		items, err := load(fctx)
		if err != nil {
			return nil, err
		}
		// Never let a pre-invalidation flight write stale results back after version advanced.
		if curVer() == ver {
			stored := slices.Clone(items)
			c.mu.Lock()
			if curVer() == ver && (c.items == nil || c.ver <= ver) {
				c.at, c.ver, c.items = ts, ver, stored
			}
			c.mu.Unlock()
		}
		return items, nil
	})
	if err != nil {
		return nil, err
	}
	return slices.Clone(res), nil
}

type readCacheState struct {
	collectors cachedSlice[collectorDetail]
	targets    cachedSlice[store.TargetRecord]
	alerts     cachedSlice[rules.Alert]
}

type sqlFlightKey struct {
	sql       string
	collector string
	hasCol    bool
	from      int64
	to        int64
}

type monitorDetailFlightKey struct {
	id     string
	ver    uint64
	cfgRev uint64
}

type cachedMonitorDetail struct {
	at     time.Time
	cfg    *config.Config
	ver    uint64
	detail api.MonitorDetail
}

type cachedCloudJob struct {
	cfg     *config.Config
	day     string
	ver     uint64
	at      time.Time
	trimmed api.JobDays
	raw     []byte
	hash    string
}

type eventStateVersioner interface {
	StateVersion() uint64
}

type APIReader interface {
	Collector(context.Context, string) (store.CollectorRecord, bool, error)
	CurrentTargets(context.Context) ([]store.TargetRecord, error)
	AlertHistory(context.Context, string, int64) ([]rules.Alert, error)
	MetricHistory(context.Context, string, string, store.HistoryRange) (store.MetricHistoryResult, error)
	TargetHistory(context.Context, string, string, store.HistoryRange) (store.TargetHistoryResult, error)
	rules.ReplaySource
}

type SQLSource interface {
	Query(context.Context, string) (rules.QueryResult, error)
	QueryParams(context.Context, string, map[string]any) (rules.QueryResult, error)
	Schema(context.Context) (store.DatabaseSchema, error)
	VisitMonitorSamples(context.Context, string, []string, int64, int64, func(string, string, int64, string)) error
}

type APIWriter interface {
	AcknowledgeAlert(context.Context, string) error
	AddSilence(context.Context, string, string, time.Duration, string) (store.Silence, error)
	RemoveSilence(context.Context, string) error
	notify.Recorder
}

type APIEditor interface {
	Validate(context.Context, map[string]*string) (config.ValidationResult, error)
	Replace(context.Context, string, []byte) (*config.Config, error)
	Update(context.Context, string, func([]byte) ([]byte, error)) (*config.Config, error)
	SaveTemplate(context.Context, string, []byte) (*config.Config, error)
	DeleteTemplate(context.Context, string) (*config.Config, error)
	SaveDashboard(context.Context, string, []byte) (*config.Config, error)
	DeleteDashboard(context.Context, string) (*config.Config, error)
	SaveDoc(context.Context, string, string) (*config.Config, error)
}

type APIProcessSource interface {
	QueryProcesses(context.Context, string, *config.Match) (collector.ProcessList, error)
}

type APIServiceSwitchSource interface {
	QueryServiceSwitch(context.Context, string) (config.ServiceSwitchSnapshot, error)
}

type APISecrets interface {
	Get(context.Context, string) ([]byte, error)
	Set(context.Context, string, []byte) error
}

type APIBackendOptions struct {
	// License is the beta gate; nil, or a build without the release switch, never gates anything.
	License        *license.Manager
	Cloud          *cloud.Manager
	Metrics        MetricExportSource
	Config         cards.TemplateSource
	Editor         APIEditor
	Read           APIReader
	SQL            SQLSource
	Write          APIWriter
	Collectors     rules.CollectorSource
	Processes      APIProcessSource
	ServiceSwitch  APIServiceSwitchSource
	Secrets        APISecrets
	NewClient      ClientFactory
	NewWebhook     WebhookFactory
	NewJSONWebhook JSONWebhookFactory
	Entropy        io.Reader
	Version        string
	Waiter         notify.Waiter
	Toast          notify.ToastClient
	Now            func() time.Time
	TestNow        func() time.Time
	NewID          func() string
	Logger         *slog.Logger
	Teams          *TeamManager
	CardActions    *CardActions
	Operations     *OperationManager
	// Home and Executable let guidance quote commands that work on this exact installation.
	Home, Executable string
	Personal         bool
	ServiceIdentity  string
	Restart          func(context.Context) (string, error)
	UpdateFeed       string
	UpdateClient     *http.Client
	OpenUpdateWindow func(ctx context.Context, action string) error
	// PanelURL returns the live local HTTP URL of the monitor panel (e.g. http://127.0.0.1:7444) when known.
	PanelURL func() string
	// PortNotice says which ports Windows kept from lgmon this time, or nil.
	PortNotice func() *api.GuidePorts
	// Events publishes live SSE updates immediately on API mutations (such as notification pause/resume).
	Events interface{ Publish(string, any) error }
	// Codex replaces the native local Codex CLI runtime in tests; DashScopeURL replaces optional Bailian in tests.
	Codex                       codex.Runtime
	DashScopeURL                string
	RemoteAssistantPollInterval time.Duration
}

type APIBackend struct {
	options            APIBackendOptions
	deviceHistory      deviceHistoryCache
	testMu             sync.Mutex
	tests              map[string]time.Time
	processMu          sync.Mutex
	processTests       map[string]time.Time
	serviceSwitchTests map[string]time.Time
	agent              agentState
	cardsMu            sync.Mutex
	cards              map[string]cardFacts
	cardFlights        flightGroup[string, cardFacts]
	cardSemOnce        sync.Once
	cardSem            chan struct{}
	detailMu           sync.Mutex
	details            map[string]cachedMonitorDetail
	detailFlight       flightGroup[monitorDetailFlightKey, api.MonitorDetail]
	processFlight      flightGroup[string, collector.ProcessList]
	devicesFlight      flightGroup[struct{}, []api.Device]
	sqlFlight          flightGroup[sqlFlightKey, api.QueryResult]
	readCache          readCacheState
	localMutSeq        atomic.Uint64
	cfgRevMu           sync.Mutex
	cfgRevOf           *config.Config
	cfgRevNum          uint64
	schemaMu           sync.Mutex
	schemaLoaded       bool
	schemaCached       store.DatabaseSchema
	schemaETag         string
	cloudDocMu         sync.Mutex
	cloudDocCfg        *config.Config
	cloudDocHashes     map[string]string
	cloudJobMu         sync.Mutex
	cloudJobs          map[string]cachedCloudJob
	cloudJobVer        atomic.Uint64
	help               helpIndex
	docs               docChoices
	// background tracks work started for later, such as building 波西米亚's index, so a shutdown can wait for it.
	background       sync.WaitGroup
	codexProbe       codexProbeCache
	storage          storageState
	autoClean        autoCleanTracker
	outboxCompactMu  sync.Mutex
	outboxCompact    func(context.Context) error
	updater          systemUpdateManager
	releaseHistory   releaseHistoryCache
	updateClientOnce sync.Once
	updateClient     *http.Client
}

// SetOutboxCompactor wires the embedded collector's Outbox.CompactNow safely into storage compaction.
func (b *APIBackend) SetOutboxCompactor(fn func(context.Context) error) {
	b.outboxCompactMu.Lock()
	b.outboxCompact = fn
	b.outboxCompactMu.Unlock()
}

func (b *APIBackend) cardFactsSem() chan struct{} {
	b.cardSemOnce.Do(func() {
		b.cardSem = make(chan struct{}, 4)
	})
	return b.cardSem
}

func (b *APIBackend) readCacheVersion() uint64 {
	v := b.localMutSeq.Load()
	if ev, ok := b.options.Events.(eventStateVersioner); ok {
		v += ev.StateVersion()
	}
	return v
}

func (b *APIBackend) invalidateReadCache() {
	b.localMutSeq.Add(1)
	b.readCache.collectors.clear()
	b.readCache.targets.clear()
	b.readCache.alerts.clear()
	b.detailMu.Lock()
	b.details = nil
	b.detailMu.Unlock()
}

func (b *APIBackend) configRev(cfg *config.Config) uint64 {
	b.cfgRevMu.Lock()
	defer b.cfgRevMu.Unlock()
	if b.cfgRevOf == nil || !b.cfgRevOf.SameRevision(cfg) {
		b.cfgRevNum++
		b.cfgRevOf = cfg
	}
	return b.cfgRevNum
}

func (b *APIBackend) cfgETag(op string, cfg *config.Config, suffix string) string {
	if suffix != "" {
		return fmt.Sprintf(`W/"%s-r%d-%s"`, op, b.configRev(cfg), suffix)
	}
	return fmt.Sprintf(`W/"%s-r%d"`, op, b.configRev(cfg))
}

func (b *APIBackend) cachedCollectorDetails(ctx context.Context) ([]collectorDetail, error) {
	return b.readCache.collectors.get(ctx, b.options.Now, b.readCacheVersion, func(fctx context.Context) ([]collectorDetail, error) {
		if source, ok := b.options.Collectors.(collectorDetailSource); ok {
			return source.CollectorDetails(fctx)
		}
		presences, err := b.options.Collectors.Collectors(fctx)
		if err != nil {
			return nil, err
		}
		details := make([]collectorDetail, 0, len(presences))
		var byID map[string]store.CollectorRecord
		if rows, ok := b.options.Read.(collectorRows); ok {
			if list, err := rows.Collectors(fctx); err == nil {
				byID = make(map[string]store.CollectorRecord, len(list))
				for _, row := range list {
					byID[row.ID] = row
				}
			}
		}
		for _, item := range presences {
			var metadata store.CollectorRecord
			if byID != nil {
				metadata = byID[item.ID]
			} else {
				var err error
				metadata, _, err = b.options.Read.Collector(fctx, item.ID)
				if err != nil {
					return nil, err
				}
			}
			details = append(details, collectorDetail{
				CollectorPresence: item,
				Version:           metadata.Version,
				ClockOffsetMS:     metadata.ClockOffsetMS,
				Cache:             metadata.Cache,
			})
		}
		return details, nil
	})
}

func (b *APIBackend) cachedCurrentTargets(ctx context.Context) ([]store.TargetRecord, error) {
	return b.readCache.targets.get(ctx, b.options.Now, b.readCacheVersion, func(fctx context.Context) ([]store.TargetRecord, error) {
		return b.options.Read.CurrentTargets(fctx)
	})
}

func (b *APIBackend) cachedFiringAlerts(ctx context.Context) ([]rules.Alert, error) {
	return b.readCache.alerts.get(ctx, b.options.Now, b.readCacheVersion, func(fctx context.Context) ([]rules.Alert, error) {
		return b.options.Read.AlertHistory(fctx, rules.StateFiring, 0)
	})
}

type apiSnapshot struct{ cfg *config.Config }

func (s apiSnapshot) Snapshot() *config.Config { return s.cfg }

func NewAPIBackend(opts APIBackendOptions) (*APIBackend, error) {
	if opts.Config == nil || opts.Editor == nil || opts.Read == nil || opts.SQL == nil || opts.Write == nil || opts.Collectors == nil || opts.Secrets == nil || opts.NewClient == nil || opts.Now == nil {
		return nil, fmt.Errorf("HTTP 业务接口缺少配置、读写存储、采集器、密钥、客户端或时钟依赖")
	}
	if opts.NewID == nil {
		opts.NewID = rand.Text
	}
	if opts.TestNow == nil {
		opts.TestNow = opts.Now
	}
	if opts.Entropy == nil {
		opts.Entropy = rand.Reader
	}
	if opts.Logger == nil {
		opts.Logger = slog.Default()
	}
	if opts.Toast == nil {
		opts.Toast = notify.NewToastClient(notify.ToastOptions{Logger: opts.Logger})
	}
	if opts.NewWebhook == nil {
		now := opts.Now
		opts.NewWebhook = func(endpoint, secret []byte) (feishu.WebhookClient, error) {
			return feishu.NewWebhookClient(endpoint, secret, feishu.WebhookOptions{Now: now})
		}
	}
	if opts.NewJSONWebhook == nil {
		now, version := opts.Now, opts.Version
		opts.NewJSONWebhook = func(endpoint, secret []byte) (notify.JSONWebhookClient, error) {
			return notify.NewJSONWebhookClient(endpoint, secret, notify.JSONWebhookOptions{Now: now, Version: version})
		}
	}
	if opts.Codex == nil {
		opts.Codex = codex.NewNativeRuntime()
	}
	backend := &APIBackend{options: opts, tests: make(map[string]time.Time), processTests: make(map[string]time.Time), serviceSwitchTests: make(map[string]time.Time)}
	backend.loadAgentSeen()
	return backend, nil
}

func (b *APIBackend) Actions() map[api.Operation]api.Action {
	result := map[api.Operation]api.Action{}
	for _, route := range api.Routes() {
		if route.ID == api.Stream || route.ID == api.OpenAPI {
			continue
		}
		result[route.ID] = func(ctx context.Context, request api.Request) (any, error) {
			if route.ID != api.TestRule {
				var cancel context.CancelFunc
				budget := 15 * time.Second
				if route.ID == api.TestNotifier || route.ID == api.FeishuTest {
					budget = 90 * time.Second
				}
				if route.ID == api.RestartService {
					budget = 50 * time.Second
				}
				if route.ID == api.ListSystemReleases || route.ID == api.ActionSystemUpdate {
					// Release history lookup (with Atom fallback) or rollback SHA256SUMS + cold desktop window startup.
					budget = 45 * time.Second
				}
				if route.ID == api.AddMonitor || route.ID == api.CreateDashboard || route.ID == api.PutDashboard || route.ID == api.ConfigureAssistant || route.ID == api.CompactStorage {
					// Saving a page runs every card query once to prove it works; compacting vacuums SQLite.
					budget = 120 * time.Second
				}
				ctx, cancel = context.WithTimeout(ctx, budget)
				defer cancel()
			}
			value, err := b.call(ctx, route.ID, request)
			if err != nil {
				var issues config.Errors
				if errors.As(err, &issues) {
					return nil, &api.Fault{Status: 422, Code: "invalid_config", Message: err.Error(), Cause: err}
				}
				if errors.Is(err, fs.ErrNotExist) || errors.Is(err, sql.ErrNoRows) {
					return nil, &api.Fault{Status: 404, Code: "not_found", Message: "请求的记录或配置不存在", Cause: err}
				}
				if errors.Is(err, store.ErrHistoryTooLarge) {
					return nil, &api.Fault{Status: 400, Code: "history_too_large", Message: err.Error(), Cause: err}
				}
			}
			if err == nil {
				if route.Method != http.MethodGet && route.Scope != api.ScopeRead {
					b.invalidateReadCache()
				}
				b.maybeNotifyTelemetry(route.ID)
			}
			return value, err
		}
	}
	return result
}

func avatarURL(avatar string) string {
	url, _ := api.RegisterAvatar(avatar)
	return url
}

func invalidAPI(message string) error {
	return &api.Fault{Status: 400, Code: "invalid_request", Message: message}
}
func missingAPI(message string) error {
	return &api.Fault{Status: 404, Code: "not_found", Message: message}
}

func (b *APIBackend) call(ctx context.Context, op api.Operation, r api.Request) (any, error) {
	if err := b.licensed(op); err != nil {
		return nil, err
	}
	cfg := b.options.Config.Snapshot()
	principal, hasPrincipal := api.CurrentPrincipal(ctx)
	isGuest := hasPrincipal && principal.Guest
	var share *guestScope
	if isGuest {
		share = configuredGuestScope(cfg)
		id := r.Params["id"]
		switch op {
		case api.ListCloudDevices, api.GetCloudDeviceBoard, api.GetCloudDeviceMonitor, api.GetCloudDeviceDoc, api.GetCloudDeviceJobDays, api.GetCloudDeviceJobDay:
			return b.cloudGuestOperation(ctx, cfg, op, r)
		case api.ListMonitors, api.GetMonitor, api.ListBoards, api.GetBoard:
			if share != nil {
				return b.guestView(ctx, cfg, share, op, id)
			}
		case api.GetMonitorDoc, api.ListJobDays, api.GetJobDay:
			if share != nil && !share.visible[id] {
				return nil, guestForbidden()
			}
		case api.TargetHistory:
			if share != nil && !share.visible[r.Params["target"]] {
				return nil, guestForbidden()
			}
		case api.GetLAN:
			value, err := b.lanOperation(ctx, op, r)
			if err != nil {
				return nil, err
			}
			state := value.(api.LANState)
			return api.LANState{
				Name:       state.Name,
				Avatar:     state.Avatar,
				AvatarURL:  state.AvatarURL,
				Hostname:   state.Hostname,
				DeviceName: state.DeviceName,
				OS:         state.OS,
				Visible:    state.Visible,
				Web:        state.Web,
			}, nil
		case api.GetLicense, api.GetAssistant, api.ListTargets, api.GetTargetsConfig, api.ListAlerts, api.ListSilences, api.ListNotificationHistory:
		default:
			return nil, guestForbidden()
		}
	}

	switch op {
	case api.GetLicense, api.ActivateLicense, api.LicenseGateSeen, api.LicenseAdmin, api.MarginEntry:
		return b.licenseOperation(ctx, op, r)
	case api.GetStorage, api.MigrateStorage, api.CompactStorage, api.ListArchives, api.ExtractArchive:
		return b.storageOperation(ctx, op, r)
	case api.ListDevices, api.GetDeviceAlerts, api.PutDeviceAlerts, api.PutProgramName:
		return b.deviceOperation(ctx, cfg, op, r)
	case api.RestartSystem, api.GetSystemUpdate, api.ActionSystemUpdate, api.ListSystemReleases:
		return b.systemOperation(ctx, op, r)
	case api.GetCloudStatus, api.CloudRequestOTP, api.CloudVerifyOTP, api.CloudRegister, api.CloudLoginPassword, api.CloudSetPassword, api.CloudResetPassword, api.CloudLogout, api.UpdateCloudSettings, api.TriggerCloudSync, api.ListCloudDevices, api.ListExternalServices, api.RenameCloudDevice, api.MergeCloudDevice, api.UnbindCloudDevice, api.GetCloudDeviceBoard, api.GetCloudDeviceMonitor, api.GetCloudDeviceDoc, api.GetCloudDeviceJobDays, api.GetCloudDeviceJobDay, api.GetCloudDeviceSystem, api.ListCloudRelations:
		return b.cloudOperation(ctx, op, r)
	case api.AgentPresence:
		return b.agentPresence(ctx, r)
	case api.ReportJobEvents:
		res, err := b.reportJobEvents(ctx, cfg, r)
		if err == nil && res.Accepted > 0 {
			b.InvalidateCloudJobCache()
			if b.options.Cloud != nil {
				b.options.Cloud.NotifyChange()
			}
		}
		return res, err
	case api.ListJobDays:
		return b.listJobDays(ctx, cfg, r)
	case api.GetJobDay:
		return b.getJobDay(ctx, cfg, r)
	case api.PutJobMonitor:
		res, err := b.putJobMonitor(ctx, cfg, r)
		if err == nil {
			b.InvalidateCloudJobCache()
			if b.options.Cloud != nil {
				b.options.Cloud.NotifyChange()
			}
		}
		return res, err
	case api.ListAgents:
		return b.listAgents(), nil
	case api.GetGuide, api.Explore, api.ListMonitors, api.AddMonitor, api.EditMonitor, api.RemoveMonitor, api.GetMonitorDoc, api.PutMonitorDoc, api.ListBoards, api.GetBoard, api.CreateBoard, api.UpdateBoard, api.DeleteBoard, api.GetMonitor, api.ListDashboardTemplates, api.CreateDashboard, api.PutDashboard, api.DeleteDashboard, api.GetAssistant, api.ConfigureAssistant, api.GetKnowledge, api.PutKnowledge:
		val, err := b.agentOperation(ctx, cfg, op, r)
		if err == nil && b.options.Cloud != nil {
			switch op {
			case api.AddMonitor, api.EditMonitor, api.RemoveMonitor, api.PutMonitorDoc, api.CreateBoard, api.UpdateBoard, api.DeleteBoard:
				b.options.Cloud.NotifyChange()
			}
		}
		return val, err
	}
	b.noteAgent(ctx, r)
	if op == api.ExportMetrics || op == api.PrometheusMetrics {
		if op == api.PrometheusMetrics {
			if !cfg.Settings.Exports.Prometheus.Enabled {
				return nil, missingAPI("Prometheus 导出未启用，请在监控器设置 exports.prometheus.enabled")
			}
			// Server.serveMetrics validates the snapshot once while encoding Prometheus text.
			return b.metricSnapshotRaw(ctx)
		}
		return b.metricSnapshot(ctx)
	}
	if op == api.ListServiceOperations || op == api.RestartService || op == api.GetServiceOperation {
		if b.options.Operations == nil {
			return nil, &api.Fault{Status: 503, Code: "operations_unavailable", Message: "监控器服务操作入口尚未就绪"}
		}
		if op == api.ListServiceOperations {
			return b.options.Operations.Policy(ctx, r.Params["id"])
		}
		if op == api.GetServiceOperation {
			return b.options.Operations.Get(ctx, r.Params["id"])
		}
		var input api.ServiceOperationInput
		if err := api.DecodeBody(r.Body, &input); err != nil {
			return nil, err
		}
		principal, _ := api.CurrentPrincipal(ctx)
		return b.options.Operations.Execute(ctx, r.Params["id"], principal.Name, input)
	}
	if op == api.GetLAN || op == api.ConfigureLAN {
		return b.lanOperation(ctx, op, r)
	}
	if (op == api.CreateDepartment || op == api.DeleteDepartment) && b.options.Teams != nil {
		value, err := b.options.Teams.Execute(ctx, op, r)
		if err != nil {
			return nil, err
		}
		return value, b.syncDepartmentFlag(ctx)
	}
	if teamOrLANOps[op] {
		if b.options.Teams == nil {
			if op == api.TeamState {
				return api.TeamStateResult{}, nil
			}
			return nil, &api.Fault{Status: 503, Code: "team_unavailable", Message: "团队功能未就绪，请启动新版 monitor 或 both"}
		}
		return b.options.Teams.Execute(ctx, op, r)
	}
	switch op {
	case api.GetAlertDiagnostics:
		source, ok := b.options.Read.(interface {
			DiagnosticPackage(context.Context, string) (store.DiagnosticPackage, error)
		})
		if !ok {
			return nil, fmt.Errorf("诊断包读取依赖不可用")
		}
		value, err := source.DiagnosticPackage(ctx, r.Params["id"])
		if errors.Is(err, store.ErrDiagnosticID) {
			return nil, invalidAPI(err.Error())
		}
		if errors.Is(err, store.ErrDiagnosticSize) {
			return nil, &api.Fault{Status: 413, Code: "diagnostic_too_large", Message: err.Error(), Cause: err}
		}
		return value, err
	case api.PreviewServiceSwitch, api.ImportServiceSwitch:
		return b.serviceSwitch(ctx, op, r)
	case api.GetNotificationPause:
		db, ok := b.options.Read.(interface {
			NotificationPause(context.Context) (store.NotificationPause, error)
		})
		if !ok {
			return nil, fmt.Errorf("通知暂停读取依赖不可用")
		}
		return db.NotificationPause(ctx)
	case api.PutNotificationPause, api.DeleteNotificationPause:
		db, ok := b.options.Write.(interface {
			SetNotificationPause(context.Context, time.Duration, string, string) (store.NotificationPause, error)
			ResumeNotifications(context.Context) (store.NotificationPause, error)
			PreparePauseResumes(context.Context) error
		})
		if !ok {
			return nil, fmt.Errorf("通知暂停写入依赖不可用")
		}
		if op == api.DeleteNotificationPause {
			state, err := db.ResumeNotifications(ctx)
			if err != nil {
				return nil, err
			}
			if err := db.PreparePauseResumes(ctx); err != nil {
				return state, err
			}
			if b.options.Events != nil {
				_ = b.options.Events.Publish("pause", state)
			}
			return state, nil
		}
		var input api.PauseInput
		if err := api.DecodeBody(r.Body, &input); err != nil {
			return nil, err
		}
		d, err := input.For.Parse()
		if err != nil {
			return nil, invalidAPI("暂停时长必须为 1 分钟到 24 小时")
		}
		by := "local"
		if principal, ok := api.CurrentPrincipal(ctx); ok {
			by = principal.Name
		}
		state, err := db.SetNotificationPause(ctx, d, input.Reason, by)
		if err != nil && (d < time.Minute || d > 24*time.Hour || len([]rune(input.Reason)) > 200) {
			return nil, invalidAPI("暂停时长必须为 1 分钟到 24 小时，原因最多 200 个字符")
		}
		if err == nil && b.options.Events != nil {
			_ = b.options.Events.Publish("pause", state)
		}
		return state, err
	case api.ListProcesses, api.TestTargetMatch:
		return b.processes(ctx, op, r)
	case api.ValidateConfig:
		var input config.ValidationInput
		if len(strings.TrimSpace(string(r.Body))) > 0 {
			if err := api.DecodeBody(r.Body, &input); err != nil {
				return nil, err
			}
		}
		if err := config.ValidateDrafts(input.Files); err != nil {
			return nil, invalidAPI(err.Error())
		}
		return b.options.Editor.Validate(ctx, input.Files)
	case api.Schema:
		b.schemaMu.Lock()
		loaded, cached, etag := b.schemaLoaded, b.schemaCached, b.schemaETag
		b.schemaMu.Unlock()
		if loaded {
			if nm, ok := api.CheckETag(r, etag); ok {
				return nm, nil
			}
			return api.PrecomputedETag{ETag: etag, Value: cached}, nil
		}
		schema, err := b.options.SQL.Schema(ctx)
		if err != nil {
			return nil, err
		}
		etag = `W/"schema-v1"`
		b.schemaMu.Lock()
		b.schemaLoaded, b.schemaCached, b.schemaETag = true, schema, etag
		b.schemaMu.Unlock()
		if nm, ok := api.CheckETag(r, etag); ok {
			return nm, nil
		}
		return api.PrecomputedETag{ETag: etag, Value: schema}, nil
	case api.Query:
		var body api.QueryInput
		if err := api.DecodeBody(r.Body, &body); err != nil {
			return nil, err
		}
		return b.runSQL(ctx, body.SQL, body.Params, "1h")
	case api.ListDashboards, api.GetDashboard, api.GetPanelData, api.BatchPanelData:
		return b.dashboard(ctx, cfg, op, r)
	case api.ListCollectors:
		details, err := b.cachedCollectorDetails(ctx)
		if err != nil {
			return nil, err
		}
		nowMS := b.options.Now().UnixMilli()
		result := make([]api.Collector, 0, len(details))
		for _, item := range details {
			result = append(result, api.Collector{
				ID:            item.ID,
				Hostname:      item.Hostname,
				Version:       item.Version,
				LastSeen:      item.LastSeen,
				Connected:     item.Connected,
				Online:        item.Connected && nowMS-item.LastSeen <= 30000,
				ClockOffsetMS: item.ClockOffsetMS,
				Config:        b.collectorConfiguration(item.ID),
				Cache:         item.Cache,
			})
		}
		slices.SortFunc(result, func(a, c api.Collector) int { return strings.Compare(a.ID, c.ID) })
		return result, nil
	case api.ListRuleErrors:
		return b.ruleErrors(ctx)
	case api.GetAlertEvents:
		return b.alertEventLogs(ctx, r)
	case api.ListTargets:
		items, err := b.targets(ctx, cfg)
		if err != nil {
			return nil, err
		}
		if share != nil {
			filtered := make([]store.TargetRecord, 0, len(items))
			for _, item := range items {
				if share.visible[item.TargetID] {
					filtered = append(filtered, item)
				}
			}
			return filtered, nil
		}
		return items, nil
	case api.TargetHistory, api.Metrics:
		period, err := b.period(r)
		if err != nil {
			return nil, err
		}
		if op == api.TargetHistory {
			return b.options.Read.TargetHistory(ctx, r.Params["collector"], r.Params["target"], period)
		}
		if rawNames := strings.TrimSpace(r.Query.Get("names")); rawNames != "" {
			if strings.TrimSpace(r.Query.Get("name")) != "" {
				return nil, invalidAPI("name 和 names 不能同时指定")
			}
			return b.batchMetricHistory(ctx, r.Query.Get("collector"), rawNames, period)
		}
		return b.options.Read.MetricHistory(ctx, r.Query.Get("collector"), r.Query.Get("name"), period)
	case api.ListAlerts:
		state := r.Query.Get("state")
		if state == "" {
			state = rules.StateFiring
		}
		if !slices.Contains([]string{rules.StateFiring, rules.StateResolved, rules.StatePending, "all"}, state) {
			return nil, invalidAPI("state 必须为 firing、resolved、pending 或 all")
		}
		since, err := apiTimestamp(r.Query.Get("since"))
		if err != nil {
			return nil, err
		}
		limitRaw := strings.TrimSpace(r.Query.Get("limit"))
		cursorRaw := strings.TrimSpace(r.Query.Get("cursor"))
		var alerts []rules.Alert
		if state == rules.StateFiring && since == 0 {
			alerts, err = b.cachedFiringAlerts(ctx)
		} else {
			alerts, err = b.options.Read.AlertHistory(ctx, state, since)
		}
		if err != nil {
			return nil, err
		}
		if share != nil {
			filtered := make([]rules.Alert, 0, len(alerts))
			for _, alert := range alerts {
				if share.visible[alert.TargetID] {
					filtered = append(filtered, alert)
				}
			}
			alerts = filtered
		}
		if limitRaw == "" && cursorRaw == "" {
			return alerts, nil
		}
		return paginateAlerts(alerts, limitRaw, cursorRaw)
	case api.AckAlert:
		if err := b.options.Write.AcknowledgeAlert(ctx, r.Params["id"]); err != nil {
			if errors.Is(err, store.ErrAlertUnavailable) {
				return nil, missingAPI("告警不存在或已恢复，请重新列出触发中告警")
			}
			return nil, err
		}
		return api.Confirmation{OK: true, Message: "告警已确认"}, nil
	case api.ListSilences:
		if isGuest {
			return []store.Silence{}, nil
		}
		reader, ok := b.options.Read.(interface {
			ActiveSilences(context.Context, int64) ([]store.Silence, error)
		})
		if !ok {
			return []store.Silence{}, nil
		}
		return reader.ActiveSilences(ctx, b.options.Now().UTC().UnixMilli())
	case api.ListNotificationHistory:
		if isGuest {
			return []store.NotificationLogEntry{}, nil
		}
		limit := 50
		if raw := strings.TrimSpace(r.Query.Get("limit")); raw != "" {
			parsed, err := strconv.Atoi(raw)
			if err != nil || parsed < 1 || parsed > 200 {
				return nil, invalidAPI("limit 必须为 1～200 的整数")
			}
			limit = parsed
		}
		reader, ok := b.options.Read.(interface {
			RecentNotifications(context.Context, int) ([]store.NotificationLogEntry, error)
		})
		if !ok {
			return []store.NotificationLogEntry{}, nil
		}
		return reader.RecentNotifications(ctx, limit)
	case api.CreateSilence:
		var body api.SilenceInput
		if err := api.DecodeBody(r.Body, &body); err != nil {
			return nil, err
		}
		reason := strings.TrimSpace(body.Reason)
		if reason == "" {
			reason = "手动静音"
		}
		duration, err := body.For.Parse()
		if err != nil || duration <= 0 || (strings.TrimSpace(body.Rule) == "") == (strings.TrimSpace(body.Target) == "") || len(reason) > 4096 {
			return nil, invalidAPI("静音须指定一个 rule 或 target、正数 for 和不超过 4096 字节的 reason")
		}
		if body.Rule != "" {
			ruleExists := slices.ContainsFunc(cfg.Rules, func(item config.Rule) bool { return item.ID == body.Rule }) ||
				slices.ContainsFunc(config.OfflineRules(cfg), func(item config.Rule) bool { return item.ID == body.Rule })
			if !ruleExists {
				return nil, missingAPI("指定的规则不存在")
			}
		}
		if body.Target != "" && !slices.ContainsFunc(cfg.Targets, func(item config.Target) bool { return item.ID == body.Target }) {
			return nil, missingAPI("指定的目标不存在")
		}
		return b.options.Write.AddSilence(ctx, body.Rule, body.Target, duration, reason)
	case api.DeleteSilence:
		if err := b.options.Write.RemoveSilence(ctx, r.Params["id"]); err != nil {
			return nil, err
		}
		return api.Confirmation{OK: true, Message: "静音已删除"}, nil
	case api.GetTargetsConfig:
		suffix := ""
		if share != nil {
			suffix = "guest"
		}
		etag := b.cfgETag("cfg-targets", cfg, suffix)
		if nm, ok := api.CheckETag(r, etag); ok {
			return nm, nil
		}
		if share != nil {
			filtered := make([]config.Target, 0, len(cfg.Targets))
			for _, t := range cfg.Targets {
				if share.visible[t.ID] {
					if !share.visible[t.Parent] {
						t.Parent = ""
					}
					t.Depends = slices.DeleteFunc(slices.Clone(t.Depends), func(edge config.Dependency) bool { return edge.Device != "" || !share.visible[edge.Target] })
					filtered = append(filtered, t)
				}
			}
			return api.PrecomputedETag{ETag: etag, Value: config.TargetsFile{Targets: filtered}}, nil
		}
		return api.PrecomputedETag{ETag: etag, Value: config.TargetsFile{Targets: cfg.Targets}}, nil
	case api.GetRulesConfig:
		etag := b.cfgETag("cfg-rules", cfg, "")
		if nm, ok := api.CheckETag(r, etag); ok {
			return nm, nil
		}
		return api.PrecomputedETag{ETag: etag, Value: config.RulesFile{Rules: cfg.Rules}}, nil
	case api.GetNotifiersConfig:
		etag := b.cfgETag("cfg-notifiers", cfg, "")
		if nm, ok := api.CheckETag(r, etag); ok {
			return nm, nil
		}
		return api.PrecomputedETag{ETag: etag, Value: config.NotifiersFile{FeishuApps: cfg.FeishuApps, Notifiers: cfg.Notifiers}}, nil
	case api.GetCardActions, api.PutCardActions:
		return b.cardActions(ctx, cfg, op, r)
	case api.GetSettingsConfig:
		etag := b.cfgETag("cfg-settings", cfg, "")
		if nm, ok := api.CheckETag(r, etag); ok {
			return nm, nil
		}
		return api.PrecomputedETag{ETag: etag, Value: cfg.Settings}, nil
	case api.PutTargetsConfig, api.PutRulesConfig, api.PutNotifiersConfig, api.PutSettingsConfig:
		kind := map[api.Operation]string{api.PutTargetsConfig: "targets", api.PutRulesConfig: "rules", api.PutNotifiersConfig: "notifiers", api.PutSettingsConfig: "settings"}[op]
		if op == api.PutNotifiersConfig {
			principal, _ := api.CurrentPrincipal(ctx)
			if !principal.Scope.Allows(api.ScopeAdmin) {
				body, err := config.ParseNotifiers(r.Body)
				if err != nil {
					return nil, err
				}
				refs := map[string]bool{}
				for _, app := range cfg.FeishuApps {
					refs[app.SecretRef] = true
				}
				for _, app := range body.FeishuApps {
					if !refs[app.SecretRef] {
						return nil, &api.Fault{Status: 403, Code: "insufficient_scope", Message: "添加或更换密钥引用需要 admin 权限，请以管理员身份运行 lgmon token create --scope admin，并通过飞书应用接口保存凭证"}
					}
				}
				for _, channel := range body.Notifiers {
					if channel.Type != "feishu_webhook" && channel.Type != "webhook" {
						continue
					}
					found := false
					for _, old := range cfg.Notifiers {
						if old.ID == channel.ID && old.Type == channel.Type && old.URLRef == channel.URLRef && old.SecretRef == channel.SecretRef {
							found = true
						}
					}
					if !found {
						return nil, &api.Fault{Status: 403, Code: "insufficient_scope", Message: "添加或更换 Webhook 凭据引用需要 admin 权限，请通过渠道凭据接口保存地址和签名密钥"}
					}
				}
			}
		}
		var updated *config.Config
		var err error
		if op == api.PutSettingsConfig {
			updated, err = b.options.Editor.Update(ctx, "settings.yaml", func(old []byte) ([]byte, error) {
				before, err := config.ParseSettings(old)
				if err != nil {
					return nil, err
				}
				after, err := config.ParseSettings(r.Body)
				if err != nil {
					return nil, err
				}
				if before.ServiceSwitch != after.ServiceSwitch {
					return nil, invalidAPI("serviceSwitch.path 只能在采集器本机设置，HTTP 不允许修改；请保留现值")
				}
				if before.RemoteOperations.Version() != after.RemoteOperations.Version() {
					return nil, invalidAPI("remoteOperations 只能在采集器本机由管理员逐条授权，HTTP/MCP 不允许修改；请保留现值")
				}
				if !sameCollectorMonitors(before.CollectorMonitors, after.CollectorMonitors) {
					return nil, invalidAPI("collectorMonitors 的信任、启用与操作授权只能在采集器本机设置，HTTP/MCP 不允许修改；请保留现值")
				}
				return r.Body, nil
			})
		} else if op == api.PutNotifiersConfig {
			updated, err = b.options.Editor.Update(ctx, "notifiers.yaml", func(old []byte) ([]byte, error) {
				if err := guardCardActionGrants(old, r.Body); err != nil {
					return nil, err
				}
				return r.Body, nil
			})
		} else {
			updated, err = b.options.Editor.Replace(ctx, kind+".yaml", r.Body)
		}
		if err != nil {
			return nil, err
		}
		switch op {
		case api.PutTargetsConfig:
			return config.TargetsFile{Targets: updated.Targets}, nil
		case api.PutRulesConfig:
			return config.RulesFile{Rules: updated.Rules}, nil
		case api.PutNotifiersConfig:
			return config.NotifiersFile{FeishuApps: updated.FeishuApps, Notifiers: updated.Notifiers}, nil
		default:
			return updated.Settings, nil
		}
	case api.TestRule:
		return b.replay(ctx, cfg, r)
	case api.TestNotifier:
		return b.testNotifier(ctx, cfg, r)
	case api.FeishuTest:
		return b.testFeishuChat(ctx, cfg, r)
	case api.FeishuSave:
		return b.saveFeishuChat(ctx, cfg, r)
	case api.FeishuCheck, api.FeishuChats:
		app, client, err := b.client(ctx, cfg, r.Query.Get("app"))
		if err != nil {
			return nil, err
		}
		defer client.Close()
		if op == api.FeishuCheck {
			return setup.Inspect(ctx, app, client), nil
		}
		return setup.QueryChats(ctx, client, "应用机器人"), nil
	case api.PutFeishuApp:
		return b.saveApp(ctx, cfg, r)
	case api.PutNotifierCredentials:
		return b.saveWebhook(ctx, cfg, r)
	case api.ListTemplates, api.GetTemplate, api.PutTemplate, api.DeleteTemplate, api.PreviewTemplate, api.BatchPreviewTemplates:
		return b.template(ctx, op, cfg, r)
	}
	return nil, fmt.Errorf("HTTP 业务操作 %s 未实现", op)
}

func (b *APIBackend) targets(ctx context.Context, cfg *config.Config) ([]store.TargetRecord, error) {
	items, err := b.cachedCurrentTargets(ctx)
	if err != nil {
		return nil, err
	}
	presences, err := b.cachedCollectorDetails(ctx)
	if err != nil {
		return nil, err
	}
	byID := map[[2]string]store.TargetRecord{}
	for _, item := range items {
		byID[[2]string{item.CollectorID, item.TargetID}] = item
	}
	result := []store.TargetRecord{}
	for _, host := range presences {
		for _, target := range cfg.Targets {
			if !target.AppliesTo(host.ID, host.Hostname) {
				continue
			}
			if target.Paused {
				result = append(result, store.TargetRecord{CollectorID: host.ID, TargetID: target.ID, State: "paused", Detail: json.RawMessage(`{"reason":"监控已暂停"}`)})
				continue
			}
			item, ok := byID[[2]string{host.ID, target.ID}]
			if !ok {
				item = store.TargetRecord{CollectorID: host.ID, TargetID: target.ID, State: "unknown", Detail: json.RawMessage(`{"reason":"尚未收到目标采样"}`)}
			}
			result = append(result, item)
		}
	}
	slices.SortFunc(result, func(a, c store.TargetRecord) int {
		if a.CollectorID != c.CollectorID {
			return strings.Compare(a.CollectorID, c.CollectorID)
		}
		return strings.Compare(a.TargetID, c.TargetID)
	})
	return result, nil
}

type alertCursor struct {
	StartedAt int64  `json:"s"`
	ID        string `json:"i"`
}

func paginateAlerts(alerts []rules.Alert, limitRaw, cursorRaw string) (api.AlertPage, error) {
	limit := 50
	if limitRaw != "" {
		parsed, err := strconv.Atoi(limitRaw)
		if err != nil || parsed < 1 || parsed > 500 {
			return api.AlertPage{}, invalidAPI("limit 必须为 1～500 的整数")
		}
		limit = parsed
	}
	var cursor *alertCursor
	if cursorRaw != "" {
		raw, err := base64.RawURLEncoding.DecodeString(cursorRaw)
		if err != nil {
			return api.AlertPage{}, invalidAPI("cursor 无效，请从第一页重新读取")
		}
		var parsed alertCursor
		if err := json.Unmarshal(raw, &parsed); err != nil || parsed.ID == "" {
			return api.AlertPage{}, invalidAPI("cursor 无效，请从第一页重新读取")
		}
		cursor = &parsed
	}
	ordered := slices.Clone(alerts)
	slices.SortFunc(ordered, func(a, b rules.Alert) int {
		if a.StartedAt != b.StartedAt {
			if a.StartedAt > b.StartedAt {
				return -1
			}
			return 1
		}
		return strings.Compare(a.ID, b.ID)
	})
	if cursor != nil {
		start := 0
		for start < len(ordered) {
			item := ordered[start]
			if item.StartedAt < cursor.StartedAt || (item.StartedAt == cursor.StartedAt && item.ID > cursor.ID) {
				break
			}
			start++
		}
		ordered = ordered[start:]
	}
	hasMore := len(ordered) > limit
	page := ordered
	if hasMore {
		page = ordered[:limit]
	}
	if page == nil {
		page = []rules.Alert{}
	}
	var nextCursor *string
	if hasMore && len(page) > 0 {
		last := page[len(page)-1]
		encoded, err := json.Marshal(alertCursor{StartedAt: last.StartedAt, ID: last.ID})
		if err == nil {
			token := base64.RawURLEncoding.EncodeToString(encoded)
			nextCursor = &token
		}
	}
	return api.AlertPage{Alerts: page, NextCursor: nextCursor, HasMore: hasMore}, nil
}

func (b *APIBackend) batchMetricHistory(ctx context.Context, collectorID, rawNames string, period store.HistoryRange) (api.MetricSeriesBatch, error) {
	seen := make(map[string]bool)
	names := make([]string, 0, 8)
	for _, part := range strings.Split(rawNames, ",") {
		name := strings.TrimSpace(part)
		if name == "" || seen[name] {
			continue
		}
		seen[name] = true
		names = append(names, name)
	}
	if len(names) == 0 {
		return api.MetricSeriesBatch{}, invalidAPI("names 不能为空")
	}
	if len(names) > 20 {
		return api.MetricSeriesBatch{}, invalidAPI("names 最多同时查询 20 个指标")
	}
	series := make(map[string][]store.MetricPoint, len(names))
	var (
		mu       sync.Mutex
		wg       sync.WaitGroup
		firstErr error
	)
	runCtx, cancel := context.WithCancel(ctx)
	defer cancel()
	sem := make(chan struct{}, min(4, len(names)))
	for _, name := range names {
		wg.Add(1)
		go func(metricName string) {
			defer wg.Done()
			select {
			case sem <- struct{}{}:
				defer func() { <-sem }()
			case <-runCtx.Done():
				return
			}
			res, err := b.options.Read.MetricHistory(runCtx, collectorID, metricName, period)
			mu.Lock()
			defer mu.Unlock()
			if err != nil {
				if firstErr == nil {
					firstErr = err
					cancel()
				}
				return
			}
			points := res.Metrics
			if points == nil {
				points = []store.MetricPoint{}
			}
			series[metricName] = points
		}(name)
	}
	wg.Wait()
	if firstErr != nil {
		return api.MetricSeriesBatch{}, firstErr
	}
	return api.MetricSeriesBatch{HistoryRange: period, Series: series}, nil
}

func apiTimestamp(text string) (int64, error) {
	if text == "" {
		return 0, nil
	}
	value, err := strconv.ParseInt(text, 10, 64)
	if err != nil || value < 0 {
		return 0, invalidAPI("时间须为非负 UTC Unix 毫秒")
	}
	return value, nil
}

func (b *APIBackend) period(r api.Request) (store.HistoryRange, error) {
	result := store.HistoryRange{From: b.options.Now().Add(-time.Hour).UnixMilli(), To: b.options.Now().UnixMilli(), Step: r.Query.Get("step")}
	for _, field := range []struct {
		name        string
		destination *int64
	}{{"from", &result.From}, {"to", &result.To}} {
		if value := r.Query.Get(field.name); value != "" {
			parsed, err := apiTimestamp(value)
			if err != nil {
				return result, err
			}
			*field.destination = parsed
		}
	}
	if result.Step == "" {
		result.Step = "raw"
		if result.To-result.From > 24*time.Hour.Milliseconds() {
			result.Step = "1m"
		}
		if result.To-result.From > 14*24*time.Hour.Milliseconds() {
			result.Step = "1h"
		}
	}
	if err := result.Validate(); err != nil {
		return result, invalidAPI(err.Error())
	}
	return result, nil
}

func (b *APIBackend) replay(ctx context.Context, cfg *config.Config, r api.Request) (any, error) {
	var body api.ReplayInput
	if len(strings.TrimSpace(string(r.Body))) > 0 {
		if bareDraft(r.Body) {
			definition, err := config.ParseRule(r.Body, cfg)
			if err != nil {
				return nil, err
			}
			body.Rule = &definition
		} else if err := api.DecodeBody(r.Body, &body); err != nil {
			return nil, err
		}
	}
	var definition config.Rule
	if body.Rule != nil {
		data, err := json.Marshal(body.Rule)
		if err != nil {
			return nil, invalidAPI("规则定义无法编码")
		}
		definition, err = config.ParseRule(data, cfg)
		if err != nil {
			return nil, err
		}
	} else {
		for _, item := range cfg.Rules {
			if item.ID == r.Params["id"] {
				definition = item
				break
			}
		}
	}
	if definition.ID == "" {
		return nil, missingAPI("规则不存在，请提供已有规则 ID 或临时规则定义")
	}
	until := b.options.Now()
	if body.To != 0 {
		until = time.UnixMilli(body.To)
	}
	since := until.Add(-24 * time.Hour)
	if body.From != 0 {
		since = time.UnixMilli(body.From)
	}
	if body.From < 0 || body.To < 0 || !until.After(since) {
		return nil, invalidAPI("回放起点必须早于终点，且时间不能为负数")
	}
	result, err := rules.Replay(ctx, rules.ReplayOptions{Config: cfg, Rule: definition, Since: since, Until: until, Now: b.options.Now, Source: b.options.Read, MinimumFor: config.FailureConfirmation})
	if err != nil {
		return nil, invalidAPI(err.Error())
	}
	return result, nil
}

func bareDraft(body []byte) bool {
	var fields map[string]json.RawMessage
	return json.Unmarshal(body, &fields) == nil && fields["id"] != nil
}

func (b *APIBackend) renderer(cfg *config.Config) (*cards.Renderer, error) {
	return cards.New(apiSnapshot{cfg}, cards.Options{Now: b.options.Now, Logger: b.options.Logger})
}

func (b *APIBackend) template(ctx context.Context, op api.Operation, cfg *config.Config, r api.Request) (any, error) {
	if op == api.ListTemplates {
		etag := b.cfgETag("templates", cfg, "")
		if nm, ok := api.CheckETag(r, etag); ok {
			return nm, nil
		}
		renderer, err := b.renderer(cfg)
		if err != nil {
			return nil, err
		}
		return api.PrecomputedETag{ETag: etag, Value: renderer.List()}, nil
	}
	if op == api.BatchPreviewTemplates {
		return b.batchPreviewTemplates(cfg, r)
	}
	id := r.Params["id"]
	if !apiID.MatchString(id) {
		return nil, invalidAPI("模板 ID 必须由小写字母、数字或横线组成")
	}
	if op == api.GetTemplate {
		etag := b.cfgETag("template", cfg, id)
		if nm, ok := api.CheckETag(r, etag); ok {
			return nm, nil
		}
		renderer, err := b.renderer(cfg)
		if err != nil {
			return nil, err
		}
		spec, err := renderer.Definition(id)
		if err != nil {
			return nil, missingAPI("指定的卡片模板不存在")
		}
		return api.PrecomputedETag{ETag: etag, Value: spec}, nil
	}
	renderer, err := b.renderer(cfg)
	if err != nil {
		return nil, err
	}
	switch op {
	case api.DeleteTemplate:
		if slices.Contains([]string{"standard", "compact", "detailed", "digest"}, id) {
			return nil, invalidAPI("预设模板不能删除，请新建自定义模板")
		}
		if _, err := b.options.Editor.DeleteTemplate(ctx, id); err != nil {
			return nil, err
		}
		return api.Confirmation{OK: true, Message: "模板已删除"}, nil
	case api.PutTemplate:
		spec, draft, err := config.ParseTemplate(r.Body, cfg)
		if err != nil {
			return nil, err
		}
		if spec.ID != id {
			return nil, invalidAPI("模板 ID 必须与接口路径一致")
		}
		renderer, err = b.renderer(draft)
		if err != nil {
			return nil, err
		}
		if err := renderer.Check(id); err != nil {
			return nil, invalidAPI(err.Error())
		}
		if _, err := b.options.Editor.SaveTemplate(ctx, id, r.Body); err != nil {
			return nil, err
		}
		return spec, nil
	case api.PreviewTemplate:
		body := api.PreviewInput{State: rules.StateFiring}
		if len(strings.TrimSpace(string(r.Body))) > 0 {
			if bareDraft(r.Body) {
				spec, _, err := config.ParseTemplate(r.Body, cfg)
				if err != nil {
					return nil, err
				}
				body.Template = &spec
			} else if err := api.DecodeBody(r.Body, &body); err != nil {
				return nil, err
			}
		}
		if !slices.Contains([]string{rules.StateFiring, rules.StateResolved, "digest"}, body.State) {
			return nil, invalidAPI("预览 state 必须为 firing、resolved 或 digest")
		}
		if body.Template != nil {
			data, err := json.Marshal(body.Template)
			if err != nil {
				return nil, invalidAPI("模板草稿无法编码")
			}
			spec, draft, err := config.ParseTemplate(data, cfg)
			if err != nil {
				return nil, err
			}
			id = spec.ID
			renderer, err = b.renderer(draft)
			if err != nil {
				return nil, err
			}
		}
		if err := renderer.Check(id); err != nil {
			return nil, invalidAPI(err.Error())
		}
		input := cards.Sample(body.State)
		input.DashboardURL = cfg.Settings.PublicBaseURL
		return renderer.Render(id, input), nil
	}
	return nil, fmt.Errorf("未知模板操作")
}

func (b *APIBackend) batchPreviewTemplates(cfg *config.Config, r api.Request) (api.BatchTemplatePreviewsResult, error) {
	var body api.BatchTemplatePreviewsInput
	if len(strings.TrimSpace(string(r.Body))) > 0 {
		if err := api.DecodeBody(r.Body, &body); err != nil {
			return api.BatchTemplatePreviewsResult{}, err
		}
	}
	states := body.States
	if len(states) == 0 {
		states = []string{rules.StateFiring, rules.StateResolved}
	}
	uniqueStates := make([]string, 0, len(states))
	for _, state := range states {
		if !slices.Contains([]string{rules.StateFiring, rules.StateResolved, "digest"}, state) {
			return api.BatchTemplatePreviewsResult{}, invalidAPI("预览 state 必须为 firing、resolved 或 digest")
		}
		if !slices.Contains(uniqueStates, state) {
			uniqueStates = append(uniqueStates, state)
		}
	}
	renderer, err := b.renderer(cfg)
	if err != nil {
		return api.BatchTemplatePreviewsResult{}, err
	}
	ids := body.IDs
	if len(ids) == 0 {
		entries := renderer.List()
		ids = make([]string, 0, len(entries))
		for _, entry := range entries {
			ids = append(ids, entry.ID)
		}
	} else if len(ids) > 64 {
		return api.BatchTemplatePreviewsResult{}, invalidAPI("一次最多预览 64 个模板")
	}
	uniqueIDs := make([]string, 0, len(ids))
	for _, id := range ids {
		if !apiID.MatchString(id) {
			return api.BatchTemplatePreviewsResult{}, invalidAPI("模板 ID 必须由小写字母、数字或横线组成")
		}
		if slices.Contains(uniqueIDs, id) {
			continue
		}
		if err := renderer.Check(id); err != nil {
			return api.BatchTemplatePreviewsResult{}, invalidAPI(err.Error())
		}
		uniqueIDs = append(uniqueIDs, id)
	}
	samples := make(map[string]cards.Input, len(uniqueStates))
	for _, state := range uniqueStates {
		input := cards.Sample(state)
		input.DashboardURL = cfg.Settings.PublicBaseURL
		samples[state] = input
	}
	previews := make(map[string]map[string]cards.Result, len(uniqueIDs))
	for _, id := range uniqueIDs {
		byState := make(map[string]cards.Result, len(uniqueStates))
		for _, state := range uniqueStates {
			byState[state] = renderer.Render(id, samples[state])
		}
		previews[id] = byState
	}
	return api.BatchTemplatePreviewsResult{Previews: previews}, nil
}

func (b *APIBackend) client(ctx context.Context, cfg *config.Config, id string) (config.FeishuApp, feishu.Client, error) {
	var app config.FeishuApp
	for _, item := range cfg.FeishuApps {
		if item.ID == id || (id == "" && len(cfg.FeishuApps) == 1) {
			app = item
			break
		}
	}
	if app.ID == "" {
		return app, nil, invalidAPI("请选择已配置的飞书应用，多个应用时需要 app 参数；首次接入请本人在网页通知向导或 lgmon feishu setup 中填写凭证")
	}
	secret, err := b.options.Secrets.Get(ctx, app.SecretRef)
	defer clear(secret)
	if err != nil {
		return app, nil, invalidAPI("无法读取飞书应用密钥，请由管理员在网页通知向导或 lgmon feishu setup 中重新保存凭证，不要把 App Secret 发给 Agent")
	}
	client, err := b.options.NewClient(app, secret)
	if err != nil {
		return app, nil, invalidAPI("创建飞书客户端失败，请检查应用配置")
	}
	return app, client, nil
}

func (b *APIBackend) testNotifier(ctx context.Context, cfg *config.Config, r api.Request) (any, error) {
	var body api.NotifierTestInput
	if len(strings.TrimSpace(string(r.Body))) > 0 {
		if err := api.DecodeBody(r.Body, &body); err != nil {
			return nil, err
		}
	}
	if err := validateTestFields(r.Body); err != nil {
		return nil, err
	}
	var channel config.Notifier
	for _, item := range cfg.Notifiers {
		if item.ID == r.Params["id"] {
			channel = item
			break
		}
	}
	if channel.ID == "" {
		return nil, missingAPI("指定的通知渠道不存在")
	}
	if body.Template != "" && body.Draft != nil {
		return nil, invalidAPI("template 和 draft 只能选择一个")
	}
	if channel.Type == "webhook" {
		if body.Template != "" || body.Draft != nil {
			return nil, invalidAPI("通用 Webhook 不使用卡片模板")
		}
		if err := b.allowTest("channel:" + channel.ID); err != nil {
			return nil, err
		}
		client, err := openJSONWebhook(ctx, b.options.Secrets, b.options.NewJSONWebhook, channel)
		if err != nil {
			return api.Confirmation{OK: false, Message: "无法读取通用 Webhook 凭据，请由管理员检查"}, nil
		}
		defer client.Close()
		input := cards.Sample("firing")
		input.Alert.ID, input.Alert.NotificationAt, input.DashboardURL = b.options.NewID(), b.options.Now().UnixMilli(), cfg.Settings.PublicBaseURL
		payload, err := json.Marshal(notify.WebhookPayload(input, b.options.Now(), true))
		if err != nil {
			return nil, err
		}
		sender, err := notify.NewWebhookSender(notify.WebhookSenderOptions{Client: client, Recorder: b.options.Write, Now: b.options.Now, Waiter: b.options.Waiter, Logger: b.options.Logger})
		if err != nil {
			return nil, err
		}
		err = sender.Send(ctx, notify.WebhookRequest{AlertID: input.Alert.ID, State: input.Alert.State, EventKey: "test:" + input.Alert.ID, NotifierID: channel.ID, Body: payload})
		if err != nil {
			return api.Confirmation{OK: false, Message: notify.UserMessage(err)}, nil
		}
		return api.Confirmation{OK: true, Message: "测试 Webhook 已提交，请在接收方确认实际收到"}, nil
	}
	if channel.Type == "toast" {
		if body.Template != "" || body.Draft != nil {
			return nil, invalidAPI("Windows 通知不使用飞书卡片模板")
		}
		if err := b.allowTest("channel:" + channel.ID); err != nil {
			return nil, err
		}
		sender, err := notify.NewToastSender(notify.ToastSenderOptions{Client: b.options.Toast, Recorder: b.options.Write, Now: b.options.Now})
		if err != nil {
			return nil, err
		}
		testID := b.options.NewID()
		launchURL := toastDashboardLink(cfg.Settings.PublicBaseURL, "#/notifications")
		result, err := sender.Send(ctx, notify.ToastRequest{
			NotifierID: channel.ID,
			AlertID:    testID,
			State:      rules.StateFiring,
			EventKey:   "test:" + testID,
			Value: notify.Toast{
				Title:         "测试通知 · 连接正常",
				Message:       "桌面提醒已启用，支持合并防打扰与静默恢复。",
				Lines:         []string{"桌面提醒已启用，支持合并防打扰与静默恢复。"},
				Attribution:   "lgmon · " + b.options.Now().Local().Format("15:04"),
				Tone:          "brand",
				Tag:           "lgmon-test",
				Group:         "lgmon-test",
				Sound:         "reminder",
				ExpireSeconds: 60,
				LaunchURL:     launchURL,
				ActionLabel:   "通知设置",
				ActionURL:     launchURL,
			},
		})
		if err != nil {
			return api.Confirmation{OK: false, Message: notify.UserMessage(err)}, nil
		}
		if result.Skipped {
			return api.Confirmation{OK: false, Message: "Windows 通知已跳过：" + result.Reason}, nil
		}
		return api.Confirmation{OK: true, Message: "Windows 通知已提交，请在当前登录会话中确认实际显示"}, nil
	}
	var client notify.CardSender
	var application config.FeishuApp
	var closeClient func() error
	var err error
	if channel.Type == "feishu_webhook" {
		var hook feishu.WebhookClient
		hook, err = openWebhook(ctx, b.options.Secrets, b.options.NewWebhook, channel)
		if err == nil {
			client, closeClient = hook, hook.Close
		}
	} else {
		var appClient feishu.Client
		application, appClient, err = b.client(ctx, cfg, channel.App)
		if err == nil {
			client, closeClient = appClient, appClient.Close
		}
	}
	if err != nil {
		return api.Confirmation{OK: false, Message: "无法读取通知渠道的凭据或配置，请由管理员在网页中修复；飞书应用也可运行 lgmon feishu setup，不要把 App Secret 发给 Agent"}, nil
	}
	defer closeClient()
	selected := body.Template
	if selected == "" && body.Draft == nil {
		selected = channel.Template
	}
	key := "channel:" + channel.ID
	if channel.Type == "feishu_app" {
		destination := channel.ChatID
		if channel.OpenID != "" {
			destination = "open_id:" + channel.OpenID
		}
		key = chatDestination(application, destination)
	}
	return b.sendTest(ctx, cfg, client, application, feishu.Chat{ID: channel.ChatID}, channel.ID, key, channel.OpenID, api.FeishuTestInput{Template: selected, Draft: body.Draft})
}

func apiNotificationFailure(err error) string {
	var failure *feishu.Error
	if errors.As(err, &failure) {
		switch failure.Kind {
		case feishu.Credentials:
			return "飞书凭证无效，请由管理员在网页通知向导或 lgmon feishu setup 中重新保存，不要把 App Secret 发给 Agent"
		case feishu.MissingScopes:
			return "飞书应用缺少发送权限，请检查接入状态"
		case feishu.NotInChat:
			return "机器人不在接收群中，请先拉入群聊"
		case feishu.RateLimited:
			return "飞书请求过于频繁，请稍后重试"
		case feishu.CardRejected:
			return "飞书拒绝了测试卡片，请检查模板"
		}
	}
	return "飞书测试发送失败，请检查网络、应用配置和服务日志"
}

var apiID = regexp.MustCompile(`^[a-z0-9-]+$`)

func (b *APIBackend) saveApp(ctx context.Context, cfg *config.Config, r api.Request) (any, error) {
	var body api.FeishuAppInput
	if err := api.DecodeBody(r.Body, &body); err != nil {
		return nil, err
	}
	if !apiID.MatchString(body.ID) || !strings.HasPrefix(body.AppID, "cli_") || len(body.AppID) <= 4 || body.Secret == "" || !slices.Contains([]string{"feishu", "lark"}, body.Domain) {
		return nil, invalidAPI("请填写合法应用 ID、以 cli_ 开头的 App ID、非空 Secret，以及 feishu 或 lark 域名类型")
	}
	app := config.FeishuApp{ID: body.ID, AppID: body.AppID, Domain: body.Domain, SecretRef: "feishu-app-" + body.ID + "-" + b.options.NewID()}
	for _, old := range cfg.FeishuApps {
		if old.ID == app.ID {
			app.Proxy = old.Proxy
		}
	}
	secret := []byte(body.Secret)
	body.Secret = ""
	defer clear(secret)
	client, err := b.options.NewClient(app, secret)
	if err != nil {
		return api.Confirmation{OK: false, Message: "创建飞书客户端失败，请检查应用配置"}, nil
	}
	defer client.Close()
	if _, err := client.TenantToken(ctx); err != nil {
		return api.Confirmation{OK: false, Message: apiNotificationFailure(err)}, nil
	}
	if err := b.options.Secrets.Set(ctx, app.SecretRef, secret); err != nil {
		return nil, &api.Fault{Status: 500, Code: "secret_save_failed", Message: "加密保存应用密钥失败，请检查服务日志", Cause: err}
	}
	if _, err := b.options.Editor.Update(ctx, "notifiers.yaml", func(data []byte) ([]byte, error) {
		updated, err := setup.ApplicationConfig(data, app)
		if err != nil {
			return nil, err
		}
		if err := guardCardActionGrants(data, updated); err != nil {
			return nil, err
		}
		return updated, nil
	}); err != nil {
		return nil, err
	}
	return api.Confirmation{OK: true, Message: "应用凭证已验证并加密保存"}, nil
}
