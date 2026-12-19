// Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor

package rules

import (
	"context"
	"crypto/rand"
	"errors"
	"fmt"
	"log/slog"
	"reflect"
	"slices"
	"sort"
	"sync"
	"time"

	"github.com/LFenX/lg-monitor/internal/collector"
	"github.com/LFenX/lg-monitor/internal/config"
	"github.com/LFenX/lg-monitor/internal/pipeline"
)

const (
	StateOK       = "ok"
	StatePending  = "pending"
	StateFiring   = "firing"
	StateResolved = "resolved"
)

type Alert struct {
	ID              string           `json:"id"`
	RuleID          string           `json:"ruleId"`
	CollectorID     string           `json:"collectorId"`
	TargetID        string           `json:"targetId"`
	State           string           `json:"state"`
	Severity        string           `json:"severity"`
	StartedAt       int64            `json:"startedAt"`
	ResolvedAt      int64            `json:"resolvedAt"`
	LastNotifiedAt  int64            `json:"lastNotifiedAt"`
	Summary         string           `json:"summary"`
	InstanceKey     string           `json:"instanceKey,omitempty"`
	AcknowledgedAt  int64            `json:"acknowledgedAt,omitempty"`
	NotificationKey string           `json:"notificationKey,omitempty"`
	NotificationAt  int64            `json:"notificationAt,omitempty"`
	Flapping        bool             `json:"flapping,omitempty"`
	Cert            *Certificate     `json:"cert,omitempty"`
	SourceTS        int64            `json:"sourceTs,omitempty"`
	EventLog        *EventLogDetails `json:"eventlog,omitempty"`
}

type Event struct {
	AlertID string `json:"alertId"`
	TS      int64  `json:"ts"`
	Kind    string `json:"kind"`
	Message string `json:"message"`
}
type Repository interface {
	ActiveAlerts(context.Context) ([]Alert, error)
	SaveTransition(context.Context, Alert, Event) error
}
type NotificationSink interface {
	Enqueue(context.Context, Alert) error
}

type pendingNotificationError struct{ cause error }

func (e *pendingNotificationError) Error() string {
	return fmt.Sprintf("加入告警通知队列失败，下次评估将重试：%v", e.cause)
}

func (e *pendingNotificationError) Unwrap() error { return e.cause }

// OnlyPendingNotifications distinguishes durable transitions awaiting delivery from failed writes.
// Every joined error must qualify; one deferred notification cannot hide a persistence failure.
func OnlyPendingNotifications(err error) bool {
	if err == nil {
		return false
	}
	if _, ok := err.(*pendingNotificationError); ok {
		return true
	}
	if joined, ok := err.(interface{ Unwrap() []error }); ok {
		children := joined.Unwrap()
		if len(children) == 0 {
			return false
		}
		for _, child := range children {
			if !OnlyPendingNotifications(child) {
				return false
			}
		}
		return true
	}
	return false
}

type TransitionObserver interface{ Transition(Alert, Event) }

type Options struct {
	Config            *config.Config
	Repository        Repository
	Notifications     NotificationSink
	Now               func() time.Time
	Clock             collector.ProbeClock
	NewID             func() string
	Logger            *slog.Logger
	CollectorHostname func(context.Context, string) (string, error)
	Collectors        CollectorSource
	Queries           QueryExecutor
	EventLogs         EventLogQueries
	Replay            bool
	Observer          TransitionObserver
	MinimumFor        time.Duration
}

type key struct{ rule, collector, target, instance string }
type targetKey struct{ collector, target string }
type targetView struct {
	state, reason, process, port, service string
	processDownAt, serviceDownAt          int64
}
type probeView struct {
	ok        bool
	message   string
	kind      string
	metrics   map[string]float64
	cert      *Certificate
	certKnown bool
}
type ruleSpec struct {
	rule   config.Rule
	target config.Target
	delay  time.Duration
}
type ruleState struct {
	phase           string
	pendingAt       time.Time
	pendingSourceAt time.Time
	alert           Alert
	next            *pendingTransition
	notify          bool
	closing         bool
}

type pendingTransition struct {
	alert Alert
	event Event
}

type Engine struct {
	minimumFor         time.Duration
	observer           TransitionObserver
	mu                 sync.Mutex
	repository         Repository
	notifications      NotificationSink
	now                func() time.Time
	startedAt          time.Time
	clock              collector.ProbeClock
	newID              func() string
	specs              []ruleSpec
	states             map[key]*ruleState
	collectors         map[string]bool
	targets            map[targetKey]targetView
	probes             map[targetKey]map[int]probeView
	logger             *slog.Logger
	collectorHostname  func(context.Context, string) (string, error)
	hostnames          map[string]string
	assignments        map[string]config.Target
	pausedRules        map[string]bool
	collectorSource    CollectorSource
	collectorClock     CollectorClock
	presence           map[string]CollectorPresence
	presenceKnown      bool
	systems            map[string]collector.SystemMetrics
	usageAt            map[string]int64
	processes          map[targetKey]map[int32]pipeline.ProcessRef
	queries            QueryExecutor
	sql                map[string]*sqlSnapshot
	backfill           map[string]bool
	backfillHeld       map[key]time.Time
	dataWindows        map[key]dataWindow
	resumeSince        map[key]time.Time
	replay             bool
	capabilityErrors   map[string]RuleError
	rulePrunePending   bool
	eventLogs          EventLogQueries
	eventLogEvaluating *EventLogDetails
	eventLogGen        map[string]uint64
	eventLogCleanGen   map[key]uint64
	eventLogCleanAt    map[key]int64
}

func New(ctx context.Context, options Options) (*Engine, error) {
	if options.Repository == nil || options.Notifications == nil {
		return nil, fmt.Errorf("规则引擎需要告警存储与通知队列")
	}
	specs, err := compile(options.Config, options.Collectors != nil, options.MinimumFor)
	if err != nil {
		return nil, err
	}
	if options.Now == nil {
		options.Now = time.Now
	}
	if options.Clock == nil {
		options.Clock = collector.NewProbeClock()
	}
	if options.NewID == nil {
		options.NewID = rand.Text
	}
	if options.Logger == nil {
		options.Logger = slog.Default()
	}
	e := &Engine{repository: options.Repository, notifications: options.Notifications, now: options.Now, startedAt: options.Now(), clock: options.Clock, newID: options.NewID, specs: specs, states: make(map[key]*ruleState), collectors: make(map[string]bool), targets: make(map[targetKey]targetView), probes: make(map[targetKey]map[int]probeView), logger: options.Logger}
	e.observer = options.Observer
	e.minimumFor = options.MinimumFor
	e.eventLogs = options.EventLogs
	if e.eventLogs == nil {
		e.eventLogs, _ = options.Repository.(EventLogQueries)
	}
	e.capabilityErrors = map[string]RuleError{}
	e.eventLogGen = map[string]uint64{}
	e.eventLogCleanGen = map[key]uint64{}
	e.eventLogCleanAt = map[key]int64{}
	e.rulePrunePending = true
	e.collectorHostname, e.hostnames = options.CollectorHostname, make(map[string]string)
	e.collectorSource = options.Collectors
	e.collectorClock, _ = options.Collectors.(CollectorClock)
	e.usageAt = map[string]int64{}
	e.systems, e.processes, e.sql, e.queries = make(map[string]collector.SystemMetrics), make(map[targetKey]map[int32]pipeline.ProcessRef), make(map[string]*sqlSnapshot), options.Queries
	e.backfill, e.backfillHeld, e.dataWindows, e.resumeSince, e.replay = make(map[string]bool), make(map[key]time.Time), make(map[key]dataWindow), make(map[key]time.Time), options.Replay
	e.updateAssignments(options.Config)
	if err := e.pruneRuleErrors(ctx); err != nil {
		return nil, err
	}
	active, err := options.Repository.ActiveAlerts(ctx)
	if err != nil {
		return nil, fmt.Errorf("恢复触发中告警失败：%w", err)
	}
	for _, alert := range active {
		identity := key{alert.RuleID, alert.CollectorID, alert.TargetID, alert.InstanceKey}
		if alert.ID == "" || alert.RuleID == "" || alert.CollectorID == "" || alert.TargetID == "" || alert.State != StateFiring || e.states[identity] != nil {
			return nil, fmt.Errorf("存储中存在无效或重复的触发中告警，请检查告警数据")
		}
		e.states[identity] = &ruleState{phase: StateFiring, alert: alert}
		e.collectors[alert.CollectorID] = true
		if err := e.loadHostname(ctx, alert.CollectorID); err != nil {
			return nil, err
		}
	}
	e.markRetired(e.specs)
	if err := e.retryClosures(ctx); err != nil {
		e.logger.Warn("Retired alert closure failed; retrying during evaluation")
	}
	return e, nil
}

func compile(cfg *config.Config, includeDefaultOffline bool, minimum ...time.Duration) ([]ruleSpec, error) {
	if cfg == nil {
		return nil, fmt.Errorf("规则配置不能为空")
	}
	targets := make(map[string]config.Target, len(cfg.Targets))
	for _, target := range cfg.Targets {
		targets[target.ID] = target
	}
	seen := make(map[string]bool)
	definitions := slices.Clone(cfg.Rules)
	hasOffline := false
	for i, rule := range definitions {
		if rule.Type == "collector_offline" {
			hasOffline = true
			if rule.For == "" {
				definitions[i].For = "30s"
			}
		}
	}
	if includeDefaultOffline && !hasOffline {
		definitions = append(definitions, config.OfflineRules(cfg)...)
	}
	specs := make([]ruleSpec, 0, len(definitions))
	for _, rule := range definitions {
		if rule.Type == "cert_expiry" && rule.Within == "" {
			rule.Within = "14d"
		}
		if rule.Type == "sql" && rule.Interval == "" {
			rule.Interval = "1m"
		}
		target, exists := targets[rule.Target]
		if rule.Type == "collector_offline" && rule.Target == "" {
			target, exists = config.Target{ID: CollectorTargetID, Name: "采集器连接"}, true
		}
		if rule.Target == "" && !rule.NeedsTarget() && rule.Type != "collector_offline" {
			target, exists = config.Target{ID: SystemTargetID, Name: "系统"}, true
			if rule.Type == "sql" {
				target.ID, target.Name = SQLTargetID, "SQL 查询"
			}
			if rule.Type == "eventlog" {
				target.ID, target.Name = EventLogTargetID, "事件日志"
			}
		}
		delay, err := rule.For.Parse()
		if rule.ID == "" || seen[rule.ID] || !exists || err != nil || delay < 0 {
			return nil, fmt.Errorf("规则 ID、目标引用或持续时间无效，请先运行 config validate")
		}
		switch rule.Type {
		case "collector_offline":
			if rule.Target != "" {
				return nil, fmt.Errorf("collector_offline 自动适用全部采集器，不填写 target")
			}
		case "process_absent":
			if target.Match.Process == "" && target.Match.Cmdline == "" && target.Match.ExeDir == "" && target.Match.WorkDir == "" {
				return nil, fmt.Errorf("process_absent 规则需要目标配置 match.process、match.cmdline、match.exeDir 或 match.workDir")
			}
		case "port_closed":
			if target.Match.Port == nil {
				return nil, fmt.Errorf("port_closed 规则需要目标配置 match.port")
			}
		case "probe_failed":
			if len(target.Probes) == 0 {
				return nil, fmt.Errorf("probe_failed 规则需要目标配置 probes")
			}
		case "metric_threshold", "service_stopped", "script_failed", "sql", "cert_expiry", "eventlog":
		default:
			return nil, fmt.Errorf("规则类型无效，请先运行 config validate")
		}
		if err := rule.ValidateCondition(target); err != nil {
			return nil, fmt.Errorf("规则 %s：%w", rule.ID, err)
		}
		if len(minimum) > 0 && rule.Type != "cert_expiry" && rule.Type != "eventlog" {
			delay = max(delay, minimum[0])
		}
		if rule.Threshold != nil {
			value := *rule.Threshold
			rule.Threshold = &value
		}
		if rule.Probe != nil {
			value := *rule.Probe
			rule.Probe = &value
		}
		if rule.Count != nil {
			value := *rule.Count
			rule.Count = &value
		}
		if target.EventLog != nil {
			value := *target.EventLog
			value.IDs, value.Levels = slices.Clone(value.IDs), slices.Clone(value.Levels)
			target.EventLog = &value
		}
		rule.Notify, target.Probes, target.Tags = slices.Clone(rule.Notify), slices.Clone(target.Probes), slices.Clone(target.Tags)
		for index := range target.Probes {
			if target.Probes[index].KeywordAbsent != nil {
				value := *target.Probes[index].KeywordAbsent
				target.Probes[index].KeywordAbsent = &value
			}
		}
		if target.Match.Port != nil {
			port := *target.Match.Port
			target.Match.Port = &port
		}
		seen[rule.ID] = true
		if rule.Target != "" && target.Paused {
			continue
		}
		specs = append(specs, ruleSpec{rule: rule, target: target, delay: delay})
	}
	return specs, nil
}

func (e *Engine) UpdateConfig(cfg *config.Config) error {
	return e.UpdateConfigContext(context.Background(), cfg)
}

func (e *Engine) UpdateConfigContext(ctx context.Context, cfg *config.Config) error {
	specs, err := compile(cfg, e.collectorSource != nil, e.minimumFor)
	if err != nil {
		return err
	}
	e.mu.Lock()
	defer e.mu.Unlock()
	e.updateAssignments(cfg)
	e.markRetired(specs)
	for _, next := range specs {
		for _, previous := range e.specs {
			if previous.rule.ID != next.rule.ID {
				continue
			}
			if previous.rule.Type != next.rule.Type || previous.rule.Target != next.rule.Target || previous.delay != next.delay {
				for id, state := range e.states {
					if id.rule == next.rule.ID && state.phase != StateFiring && state.next == nil && !state.closing {
						delete(e.states, id)
					}
				}
			}
			if !reflect.DeepEqual(previous.target.Probes, next.target.Probes) {
				for id := range e.probes {
					if id.target == next.target.ID {
						delete(e.probes, id)
					}
				}
			}
			if !reflect.DeepEqual(previous.target.Match, next.target.Match) {
				for id := range e.targets {
					if id.target == next.target.ID {
						delete(e.targets, id)
					}
				}
			}
		}
	}
	e.specs = specs
	e.rulePrunePending = true
	pruneErr := e.pruneRuleErrors(ctx)
	e.dataWindows, e.resumeSince = make(map[key]dataWindow), make(map[key]time.Time)
	e.backfillHeld = make(map[key]time.Time)
	e.eventLogCleanGen, e.eventLogCleanAt = make(map[key]uint64), make(map[key]int64)
	for id := range e.sql {
		delete(e.sql, id)
	}
	return errors.Join(pruneErr, e.retryClosures(ctx))
}

const closedMessage = "规则已删除或修改，告警已关闭"
const pausedClosedMessage = "监控已暂停，告警已关闭"

func (e *Engine) markRetired(next []ruleSpec) {
	configured := make(map[string]ruleSpec, len(next))
	previous := make(map[string]ruleSpec, len(e.specs))
	for _, spec := range next {
		configured[spec.rule.ID] = spec
	}
	for _, spec := range e.specs {
		previous[spec.rule.ID] = spec
	}
	active := func(id key) bool {
		spec, exists := configured[id.rule]
		old, hadOld := previous[id.rule]
		paired := spec.rule.Type != "collector_offline" || !e.presenceKnown || e.presence[id.collector].ID != ""
		instance := spec.rule.Type != "cert_expiry" || certificateInstanceActive(spec, id)
		return exists && paired && instance && spec.target.ID == id.target && spec.target.AppliesTo(id.collector, e.hostnames[id.collector]) && (!hadOld || sameCondition(old.rule, spec.rule))
	}
	for id := range e.dataWindows {
		if !active(id) {
			delete(e.dataWindows, id)
		}
	}
	for id := range e.resumeSince {
		if !active(id) {
			delete(e.resumeSince, id)
		}
	}
	for id := range e.backfillHeld {
		if !active(id) {
			delete(e.backfillHeld, id)
		}
	}
	for id := range e.eventLogCleanAt {
		if !active(id) {
			delete(e.eventLogCleanAt, id)
			delete(e.eventLogCleanGen, id)
		}
	}
	at := e.now().UTC().UnixMilli()
	for id, state := range e.states {
		if state.closing {
			continue
		}
		if active(id) {
			continue
		}
		if state.phase != StateFiring && state.next == nil {
			delete(e.states, id)
			continue
		}
		alert := state.alert
		if state.next != nil {
			alert = state.next.alert
		}
		message := closedMessage
		if e.pausedRules[id.rule] {
			message = pausedClosedMessage
		}
		alert.State, alert.ResolvedAt, alert.Summary = StateResolved, at, message
		state.next = &pendingTransition{alert: alert, event: Event{AlertID: alert.ID, TS: at, Kind: "closed", Message: message}}
		state.notify, state.closing = false, true
	}
}

func (e *Engine) retryClosures(ctx context.Context) error {
	var failures []error
	for id, state := range e.states {
		if !state.closing {
			continue
		}
		if err := e.finishTransition(ctx, state); err != nil {
			failures = append(failures, err)
		} else {
			delete(e.states, id)
		}
	}
	return errors.Join(failures...)
}

func (e *Engine) Handle(ctx context.Context, message pipeline.Message) error {
	return e.HandleBatch(ctx, []pipeline.Message{message})
}

func (e *Engine) HandleBatch(ctx context.Context, messages []pipeline.Message) error {
	if err := ctx.Err(); err != nil {
		return fmt.Errorf("处理采集记录已取消：%w", err)
	}
	for _, message := range messages {
		if err := message.Validate(); err != nil {
			return err
		}
	}
	e.mu.Lock()
	for _, message := range messages {
		if err := e.observe(ctx, message); err != nil {
			e.mu.Unlock()
			return err
		}
		e.observeBackfill(message)
	}
	failure := e.evaluate(ctx)
	jobs := e.prepareSQL(e.now())
	e.mu.Unlock()
	return errors.Join(failure, e.runSQL(ctx, jobs))
}

func (e *Engine) observe(ctx context.Context, message pipeline.Message) error {
	if err := e.loadHostname(ctx, message.CollectorID); err != nil {
		return err
	}
	e.collectors[message.CollectorID] = true
	var targetID string
	if message.TargetStatus != nil {
		targetID = message.TargetStatus.TargetID
	} else if message.ProbeResult != nil {
		targetID = message.ProbeResult.TargetID
	} else if message.ProcessSample != nil {
		targetID = message.ProcessSample.TargetID
	}
	if targetID != "" {
		assignment, exists := e.assignments[targetID]
		if !exists || !assignment.AppliesTo(message.CollectorID, e.hostnames[message.CollectorID]) {
			return nil
		}
	}
	switch message.Kind {
	case pipeline.KindTargetStatus:
		status := message.TargetStatus
		id := targetKey{message.CollectorID, status.TargetID}
		old := e.targets[id]
		next := targetView{state: status.State, reason: status.Reason, process: status.Process, port: status.Port, service: status.Service}
		if status.Process == collector.ProcessMissing {
			next.processDownAt = old.processDownAt
			if next.processDownAt == 0 {
				next.processDownAt = message.TS
			}
		}
		if status.Service == "stopped" || status.Service == "missing" || status.Service == "deleted" || status.Service == "paused" {
			next.serviceDownAt = old.serviceDownAt
			if next.serviceDownAt == 0 {
				next.serviceDownAt = message.TS
			}
		}
		e.targets[id] = next
		e.processes[id] = make(map[int32]pipeline.ProcessRef, len(status.Processes))
		for _, process := range status.Processes {
			e.processes[id][process.PID] = process
		}
	case pipeline.KindProbeResult:
		probe := message.ProbeResult
		id := targetKey{message.CollectorID, probe.TargetID}
		if e.probes[id] == nil {
			e.probes[id] = make(map[int]probeView)
		}
		view := probeView{ok: probe.OK, message: probe.Error, kind: probe.Type, metrics: cloneMetrics(probe.Metrics), certKnown: probe.TLSNotAfter != 0}
		if view.certKnown {
			view.cert = &Certificate{NotAfter: probe.TLSNotAfter, Subject: probe.TLSSubject}
		} else {
			view.cert = e.probes[id][probe.Probe].cert
		}
		e.probes[id][probe.Probe] = view
	case pipeline.KindSystemMetrics:
		next := cloneSystem(*message.SystemMetrics)
		// Containers come with about one sample in six; the samples between keep the last list for up to
		// two minutes, so a container rule does not flicker to unknown in between.
		if next.Containers != nil || next.ContainerError != "" || next.Top != nil {
			e.usageAt[message.CollectorID] = next.TS
		} else if old, ok := e.systems[message.CollectorID]; ok && next.TS-e.usageAt[message.CollectorID] < 2*time.Minute.Milliseconds() {
			next.Containers, next.Top, next.ProcessCount = old.Containers, old.Top, old.ProcessCount
		}
		e.systems[message.CollectorID] = next
	case pipeline.KindProcessSample:
		sample := message.ProcessSample
		id := targetKey{message.CollectorID, sample.TargetID}
		if old, exists := e.processes[id][sample.PID]; exists && old.CreatedAt == sample.CreatedAt {
			old.CPUPercent, old.RSS = sample.CPUPercent, sample.RSS
			e.processes[id][sample.PID] = old
		}
	case pipeline.KindEventLog:
		if e.eventLogGen == nil {
			e.eventLogGen = map[string]uint64{}
		}
		e.eventLogGen[message.CollectorID]++
	default:
		return nil
	}
	return nil
}

func (e *Engine) Evaluate(ctx context.Context) error {
	e.mu.Lock()
	failure := e.evaluate(ctx)
	jobs := e.prepareSQL(e.now())
	e.mu.Unlock()
	return errors.Join(failure, e.runSQL(ctx, jobs))
}

func (e *Engine) evaluate(ctx context.Context) error {
	if err := ctx.Err(); err != nil {
		return fmt.Errorf("规则评估已取消：%w", err)
	}
	now := e.now()
	presenceErr := e.refreshPresence(ctx)
	collectors := make([]string, 0, len(e.collectors))
	for id := range e.collectors {
		collectors = append(collectors, id)
	}
	sort.Strings(collectors)
	var failures []error
	if presenceErr != nil {
		failures = append(failures, presenceErr)
	}
	if err := e.pruneRuleErrors(ctx); err != nil {
		failures = append(failures, err)
	}
	if presenceErr == nil {
		if err := e.checkCertificateCapabilities(ctx, now); err != nil {
			failures = append(failures, err)
		}
	}
	if err := e.retryClosures(ctx); err != nil {
		failures = append(failures, err)
	}
	for _, spec := range e.specs {
		if spec.rule.Type == "sql" {
			if err := e.retrySQL(ctx, spec, now); err != nil {
				failures = append(failures, err)
			}
			continue
		}
		if spec.rule.Type == "collector_offline" && (e.collectorSource == nil || presenceErr != nil) {
			continue
		}
		for _, id := range collectors {
			if spec.rule.Type != "collector_offline" && e.backfill[id] {
				continue
			}
			if spec.rule.Type == "collector_offline" && e.presence[id].ID == "" {
				continue
			}
			if !spec.target.AppliesTo(id, e.hostnames[id]) {
				continue
			}
			if err := e.evaluateRule(ctx, spec, id, now); err != nil {
				failures = append(failures, err)
			}
		}
	}
	return errors.Join(failures...)
}

func (e *Engine) loadHostname(ctx context.Context, id string) error {
	if e.collectorHostname == nil {
		return nil
	}
	hostname, err := e.collectorHostname(ctx, id)
	if err != nil {
		return fmt.Errorf("读取规则适用的采集器主机名失败：%w", err)
	}
	previous, existed := e.hostnames[id]
	e.hostnames[id] = hostname
	if existed && previous != hostname {
		e.markRetired(e.specs)
	}
	return nil
}

func (e *Engine) updateAssignments(cfg *config.Config) {
	next := make(map[string]config.Target, len(cfg.Targets))
	paused := make(map[string]bool)
	for _, target := range cfg.Targets {
		if target.Paused {
			paused[target.ID] = true
			continue
		}
		next[target.ID] = config.Target{ID: target.ID, Collector: target.Collector}
	}
	pausedRules := make(map[string]bool)
	for _, rule := range cfg.Rules {
		if rule.Target != "" && paused[rule.Target] {
			pausedRules[rule.ID] = true
		}
	}
	for targetID, previous := range e.assignments {
		updated, exists := next[targetID]
		if exists && previous.Collector == updated.Collector {
			continue
		}
		for id := range e.targets {
			if id.target == targetID {
				delete(e.targets, id)
			}
		}
		for id := range e.probes {
			if id.target == targetID {
				delete(e.probes, id)
			}
		}
		for id := range e.processes {
			if id.target == targetID {
				delete(e.processes, id)
			}
		}
	}
	e.assignments = next
	e.pausedRules = pausedRules
}

func (e *Engine) evaluateRule(ctx context.Context, spec ruleSpec, id string, now time.Time) error {
	if spec.rule.Type == "eventlog" {
		return e.evaluateEventLog(ctx, spec, id, now)
	}
	var failures []error
	for _, value := range e.conditions(spec, id, now) {
		if err := e.evaluateCondition(ctx, spec, value.identity, now, value.met, value.known, value.reason); err != nil {
			failures = append(failures, err)
		}
	}
	return errors.Join(failures...)
}

func (e *Engine) evaluateCondition(ctx context.Context, spec ruleSpec, identity key, now time.Time, met, known bool, reason string) error {
	if until, held := e.backfillHeld[identity]; held {
		if now.Before(until) {
			return nil
		}
		delete(e.backfillHeld, identity)
	}
	id := identity.collector
	state := e.states[identity]
	if state == nil {
		state = &ruleState{phase: StateOK}
		e.states[identity] = state
	}
	if state.closing {
		return nil
	}
	// An uncertain commit is retried before reacting to newer data, using the original ID and event.
	if err := e.finishTransition(ctx, state); err != nil {
		return err
	}
	if !known || !met {
		delete(e.resumeSince, identity)
		if state.phase == StatePending {
			state.phase, state.pendingAt, state.pendingSourceAt = StateOK, time.Time{}, time.Time{}
		}
		if known && !met && state.phase == StateFiring {
			alert := state.alert
			if spec.rule.Type == "cert_expiry" {
				alert.Cert = e.certificate(identity)
			}
			alert.State, alert.ResolvedAt = StateResolved, now.UTC().UnixMilli()
			alert.Summary = fmt.Sprintf("%s：%s 已恢复", display(spec.rule.Name, spec.rule.ID), display(spec.target.Name, spec.target.ID))
			if spec.rule.Type == "collector_offline" {
				alert.Summary = fmt.Sprintf("%s：采集器 %s 已恢复连接", display(spec.rule.Name, spec.rule.ID), display(e.hostnames[id], id))
			}
			if spec.rule.Type == "cert_expiry" && alert.Cert != nil {
				alert.Summary = fmt.Sprintf("%s：%s 证书已续期，%s", display(spec.rule.Name, spec.rule.ID), display(spec.target.Name, spec.target.ID), alert.Cert.Message(now))
			}
			return e.transition(ctx, state, alert, now)
		}
		return nil
	}
	if state.phase == StateFiring {
		delete(e.resumeSince, identity)
		if spec.rule.Type == "cert_expiry" {
			state.alert.Cert = e.certificate(identity)
			state.alert.Summary = fmt.Sprintf("%s：%s %s", display(spec.rule.Name, spec.rule.ID), display(spec.target.Name, spec.target.ID), reason)
		}
		return e.renotify(ctx, spec, state, now)
	}
	if state.phase != StatePending {
		state.phase, state.pendingAt, state.alert = StatePending, now, Alert{}
		state.pendingSourceAt = time.Time{}
	}
	if since, exists := e.resumeSince[identity]; exists {
		state.pendingAt = clockAdjustedTime(since, e.clockOffset(identity.collector))
		state.pendingSourceAt = since
		delete(e.resumeSince, identity)
	}
	confirmFrom := state.pendingAt
	if spec.rule.Type == "collector_offline" {
		state.pendingAt = time.UnixMilli(e.presence[id].LastSeen)
		confirmFrom = state.pendingAt
		// After a reboot or monitor restart, give every paired collector the full confirmation delay to reconnect.
		if !e.replay && confirmFrom.Before(e.startedAt) {
			confirmFrom = e.startedAt
		}
	}
	if now.Sub(confirmFrom) < spec.delay {
		return nil
	}
	startedAt := state.pendingAt
	if !state.pendingSourceAt.IsZero() {
		startedAt = state.pendingSourceAt
	}
	alert := Alert{ID: e.newID(), RuleID: spec.rule.ID, CollectorID: id, TargetID: spec.target.ID, InstanceKey: identity.instance, State: StateFiring, Severity: spec.rule.Severity, StartedAt: startedAt.UTC().UnixMilli(), Summary: fmt.Sprintf("%s：%s %s", display(spec.rule.Name, spec.rule.ID), display(spec.target.Name, spec.target.ID), reason)}
	if spec.rule.Type == "cert_expiry" {
		alert.Cert = e.certificate(identity)
	}
	if spec.rule.Type == "eventlog" {
		alert.EventLog = e.eventLogEvaluating
	}
	if spec.rule.Type == "process_absent" {
		alert.SourceTS = e.targets[targetKey{id, spec.target.ID}].processDownAt
	}
	if spec.rule.Type == "service_stopped" {
		alert.SourceTS = e.targets[targetKey{id, spec.target.ID}].serviceDownAt
	}
	if spec.rule.Type == "collector_offline" {
		alert.Summary = fmt.Sprintf("%s：采集器 %s 已失联，请检查采集器进程与网络", display(spec.rule.Name, spec.rule.ID), display(e.hostnames[id], id))
	}
	if alert.ID == "" {
		return fmt.Errorf("告警 ID 生成失败")
	}
	return e.transition(ctx, state, alert, now)
}

func display(name, fallback string) string {
	if name != "" {
		return name
	}
	return fallback
}

func (e *Engine) transition(ctx context.Context, state *ruleState, alert Alert, at time.Time) error {
	return e.notificationTransition(ctx, state, alert, alert.State, at)
}

func (e *Engine) notificationTransition(ctx context.Context, state *ruleState, alert Alert, kind string, at time.Time) error {
	alert.NotificationAt, alert.NotificationKey = at.UTC().UnixMilli(), fmt.Sprintf("%s:%d", kind, at.UTC().UnixMilli())
	event := Event{AlertID: alert.ID, TS: at.UTC().UnixMilli(), Kind: kind, Message: alert.Summary}
	state.next = &pendingTransition{alert: alert, event: event}
	return e.finishTransition(ctx, state)
}

func (e *Engine) finishTransition(ctx context.Context, state *ruleState) error {
	if state.next != nil {
		if err := e.repository.SaveTransition(ctx, state.next.alert, state.next.event); err != nil {
			return fmt.Errorf("保存告警状态失败，下次评估将重试：%w", err)
		}
		if e.observer != nil {
			e.observer.Transition(state.next.alert, state.next.event)
		}
		state.phase, state.alert = state.next.alert.State, state.next.alert
		state.notify = state.next.event.Kind != "closed"
		state.next = nil
	}
	if state.notify {
		alert := state.alert
		if policy, ok := e.repository.(NotificationPolicy); ok {
			decision, err := policy.EvaluateNotification(ctx, alert, e.now())
			if err != nil {
				return fmt.Errorf("读取告警通知策略失败，下次评估将重试：%w", err)
			}
			if decision.Suppressed != "" {
				state.notify = false
				return nil
			}
			alert.Flapping = decision.Digest
		}
		if err := e.notifications.Enqueue(ctx, alert); err != nil {
			return &pendingNotificationError{cause: err}
		}
		state.notify = false
	}
	return nil
}

func (e *Engine) condition(spec ruleSpec, collectorID string) (met, known bool, reason string) {
	if spec.rule.Type == "collector_offline" {
		return e.collectorCondition(spec, collectorID)
	}
	if spec.rule.Type == "metric_threshold" {
		return e.metricCondition(spec, collectorID)
	}
	id := targetKey{collectorID, spec.target.ID}
	target, exists := e.targets[id]
	if !exists {
		return false, false, ""
	}
	switch spec.rule.Type {
	case "service_stopped":
		switch target.service {
		case "stopped", "missing", "deleted", "paused":
			return true, true, "服务已停止"
		case "running":
			return false, true, ""
		default:
			return false, false, ""
		}
	case "script_failed":
		return e.scriptCondition(spec, id)
	case "process_absent":
		return target.process == collector.ProcessMissing, target.process == collector.ProcessMissing || target.process == collector.ProcessFound, "进程不在"
	case "port_closed":
		if target.process == collector.ProcessUnknown || target.port == collector.PortUnknown || target.port == "" {
			return false, false, ""
		}
		return target.port == collector.PortClosed && target.process != collector.ProcessMissing, true, "端口未监听"
	}
	if target.state == collector.StateUnknown {
		return false, false, ""
	}
	if spec.rule.Type == "probe_failed" && e.hasUnderlyingDownRule(spec.target.ID, target) {
		return false, true, ""
	}
	allKnown := true
	for index := range spec.target.Probes {
		result, exists := e.probes[id][index]
		if !exists {
			allKnown = false
			continue
		}
		if !result.ok {
			return true, true, fmt.Sprintf("第 %d 个探测失败：%s", index+1, display(result.message, "未通过"))
		}
	}
	return false, allKnown, ""
}

func (e *Engine) Run(ctx context.Context) error {
	ticker := e.clock.NewTicker(time.Second)
	defer ticker.Stop()
	consecutiveFailures := 0
	for {
		select {
		case <-ctx.Done():
			return nil
		case <-ticker.Ticks():
			if err := e.Evaluate(ctx); err != nil {
				if ctx.Err() != nil {
					return nil
				}
				consecutiveFailures++
				e.logger.Warn("Rule evaluation failed; retrying next tick", "consecutiveFailures", consecutiveFailures)
			} else {
				consecutiveFailures = 0
			}
		}
	}
}

type Status struct {
	RuleID      string `json:"ruleId"`
	CollectorID string `json:"collectorId"`
	TargetID    string `json:"targetId"`
	State       string `json:"state"`
	PendingAt   int64  `json:"pendingAt"`
	AlertID     string `json:"alertId,omitempty"`
	InstanceKey string `json:"instanceKey,omitempty"`
}

func (e *Engine) Snapshot() []Status {
	e.mu.Lock()
	defer e.mu.Unlock()
	result := make([]Status, 0, len(e.states))
	for id, state := range e.states {
		status := Status{RuleID: id.rule, CollectorID: id.collector, TargetID: id.target, InstanceKey: id.instance, State: state.phase, AlertID: state.alert.ID}
		if state.phase == StatePending {
			status.PendingAt = state.pendingAt.UTC().UnixMilli()
		}
		result = append(result, status)
	}
	sort.Slice(result, func(i, j int) bool {
		a, b := result[i], result[j]
		if a.CollectorID != b.CollectorID {
			return a.CollectorID < b.CollectorID
		}
		if a.RuleID != b.RuleID {
			return a.RuleID < b.RuleID
		}
		if a.TargetID != b.TargetID {
			return a.TargetID < b.TargetID
		}
		return a.InstanceKey < b.InstanceKey
	})
	return result
}
