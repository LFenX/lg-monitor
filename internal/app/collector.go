// Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor

package app

import (
	"context"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"reflect"
	"slices"
	"time"

	"github.com/LFenX/lg-monitor/internal/collector"
	"github.com/LFenX/lg-monitor/internal/collector/match"
	"github.com/LFenX/lg-monitor/internal/config"
	"github.com/LFenX/lg-monitor/internal/pipeline"
)

type CollectorConfig interface {
	Subscribe(context.Context) <-chan *config.Config
}

type CollectorOptions struct {
	ID            string
	Config        CollectorConfig
	Processes     collector.ProcessSource
	ProcessEvents collector.ProcessEventSource
	Ports         collector.PortSource
	Metrics       collector.MetricsSource
	// Containers adds the running containers to the device view; nil leaves them out.
	Containers collector.ContainerSource
	Services   collector.ServiceSource
	EventLogs  collector.EventLogSource
	// JobFiles reads batch jobs' JSON Lines files; nil leaves file sources unread.
	JobFiles          collector.JobFileSource
	Inventory         collector.InventorySource
	Snapshots         *collector.SnapshotCache
	Probes            collector.ProbeExecutor
	Sink              pipeline.Sink
	Now               func() time.Time
	Clock             collector.ProbeClock
	Interval          time.Duration
	ProcessInterval   time.Duration
	SnapshotInterval  time.Duration
	SystemInterval    time.Duration
	ServiceInterval   time.Duration
	InventoryInterval time.Duration
	Logger            *slog.Logger
}

type Collector struct{ options CollectorOptions }

func NewCollector(options CollectorOptions) (*Collector, error) {
	if options.Config == nil || options.Processes == nil || options.Ports == nil || options.Probes == nil || options.Sink == nil || options.ID == "" {
		return nil, fmt.Errorf("采集器需要身份、配置源、进程源、端口源、探测器和消息接收端")
	}
	if options.Now == nil {
		options.Now = time.Now
	}
	if options.Clock == nil {
		options.Clock = collector.NewProbeClock()
	}
	if options.Logger == nil {
		options.Logger = slog.Default()
	}
	if options.Interval == 0 {
		options.Interval = 2 * time.Second
	}
	if options.ProcessInterval == 0 {
		options.ProcessInterval = 15 * time.Second
	}
	if options.SnapshotInterval == 0 {
		options.SnapshotInterval = 10 * time.Second
	}
	if options.SystemInterval == 0 {
		options.SystemInterval = 5 * time.Second
	}
	if options.ServiceInterval == 0 {
		options.ServiceInterval = 10 * time.Second
	}
	if options.InventoryInterval == 0 {
		options.InventoryInterval = time.Minute
	}
	if options.InventoryInterval < 0 {
		return nil, fmt.Errorf("启动项与计划任务采集间隔必须为正数")
	}
	if options.SystemInterval < 0 || options.ServiceInterval < 0 {
		return nil, fmt.Errorf("系统与服务采集间隔必须为正数")
	}
	if options.Interval < 0 || options.ProcessInterval < 0 || options.SnapshotInterval < options.Interval {
		return nil, fmt.Errorf("采集间隔必须为正数，全量快照间隔不能小于采集间隔")
	}
	return &Collector{options: options}, nil
}

type probeForwarder struct{ emitter *pipeline.Emitter }

func (f probeForwarder) WriteProbe(ctx context.Context, result collector.ProbeResult) error {
	return f.emitter.Emit(ctx, pipeline.Message{Kind: pipeline.KindProbeResult, TS: result.TS, ProbeResult: &result})
}

func (c *Collector) Run(parent context.Context) (err error) {
	if parent.Err() != nil {
		return nil
	}
	options := c.options
	ctx, cancel := context.WithCancel(parent)
	defer cancel()
	emitter, err := pipeline.NewEmitter(options.ID, options.Sink, options.Now)
	if err != nil {
		return err
	}
	auxiliaryDone := make(chan error, 1)
	go func() {
		failure := c.runAuxiliary(ctx, emitter)
		auxiliaryDone <- failure
		if failure != nil {
			cancel()
		}
	}()
	defer func() {
		cancel()
		if failure := <-auxiliaryDone; failure != nil {
			err = errors.Join(err, failure)
		}
	}()
	updates := options.Config.Subscribe(ctx)
	var active *config.Config
	select {
	case <-ctx.Done():
		return nil
	case initial, ok := <-updates:
		if ctx.Err() != nil {
			return nil
		}
		if !ok || initial == nil {
			return fmt.Errorf("配置订阅未提供初始快照")
		}
		active = initial
	}
	matcher, err := match.New(processTargets(active.Targets))
	if err != nil {
		return fmt.Errorf("创建监控目标匹配器失败：%w", err)
	}
	ticker := options.Clock.NewTicker(options.Interval)
	defer ticker.Stop()
	var processSnapshotTicks <-chan time.Time
	// Avoid redundant full process+port scans when the main collection ticker already refreshes faster or equally often.
	if options.Snapshots != nil && (options.Interval <= 0 || options.ProcessInterval < options.Interval) {
		processSnapshotTicker := options.Clock.NewTicker(options.ProcessInterval)
		defer processSnapshotTicker.Stop()
		processSnapshotTicks = processSnapshotTicker.Ticks()
	}
	last := make(map[string]match.Result)
	var processEvents *processEventMonitor
	var processWake <-chan struct{}
	var processTicks <-chan time.Time
	if options.ProcessEvents != nil {
		processEvents = newProcessEventMonitor(ctx, options.ProcessEvents, options.Clock, options.Logger)
		processWake = processEvents.wake
		debounce := options.Clock.NewTicker(200 * time.Millisecond)
		processTicks = debounce.Ticks()
		defer debounce.Stop()
		defer func() { cancel(); <-processEvents.done }()
	}
	processPending := false
	var lastFull time.Time
	consecutiveFailures := 0
	sourceFailed := false
	collect := func(force, sampleProcesses bool) error {
		sourceFailed = false
		processes, err := options.Processes.Snapshot(ctx)
		if err != nil {
			sourceFailed = true
			return fmt.Errorf("采集进程失败：%w", err)
		}
		ports, err := options.Ports.ListeningTCP(ctx)
		if err != nil {
			sourceFailed = true
			return fmt.Errorf("采集端口失败：%w", err)
		}
		at := options.Now()
		if options.Snapshots != nil {
			options.Snapshots.UpdateProcesses(at.UTC().UnixMilli(), processes, ports)
		}
		full := force || lastFull.IsZero() || at.Sub(lastFull) >= options.SnapshotInterval
		snapshot := collector.ProcessSnapshot{Processes: processes, Ports: ports}
		if options.Services != nil {
			names := make([]string, 0)
			for _, target := range active.Targets {
				if !target.Paused && target.Match.Service != "" {
					names = append(names, target.Match.Service)
				}
			}
			if len(names) > 0 {
				services, err := options.Services.Lookup(ctx, names)
				if err != nil {
					options.Logger.Warn("Target service lookup failed; retaining unknown service facts")
				} else {
					snapshot.Services, snapshot.ServicesKnown = services, true
				}
			}
		}
		directories, _ := options.Processes.(collector.WorkingDirectorySource)
		processes, err = matcher.ResolveDirectories(ctx, snapshot, directories)
		if err != nil {
			return err
		}
		var results []match.Result
		if snapshot.ServicesKnown {
			results = matcher.MatchWithServices(processes, ports, snapshot.Services)
		} else {
			results = matcher.Match(processes, ports)
		}
		if processEvents != nil {
			// Arm exits for a newly matched PID before a monitor can observe its up state.
			processEvents.update(newProcessInterest(activeTargets(active.Targets), results))
		}
		next := make(map[string]match.Result, len(results))
		batch := make([]pipeline.Message, 0, len(results)*2)
		ts := at.UTC().UnixMilli()
		for _, result := range results {
			previous, exists := last[result.TargetID]
			if full || !exists || !sameTargetStatus(previous, result) {
				refs := make([]pipeline.ProcessRef, 0, len(result.Processes))
				for _, process := range result.Processes {
					refs = append(refs, pipeline.Ref(process))
				}
				status := &pipeline.TargetStatus{TargetID: result.TargetID, State: result.State, Process: result.Process, Port: result.Port, Reason: result.Reason, Processes: refs, Ports: result.Ports, Full: full, Service: result.Service, ServiceName: result.ServiceName}
				batch = append(batch, pipeline.Message{Kind: pipeline.KindTargetStatus, TS: ts, TargetStatus: status})
			}
			if sampleProcesses {
				for _, process := range result.Processes {
					sample := &pipeline.ProcessSample{TargetID: result.TargetID, PID: process.PID, CreatedAt: process.CreatedAt, CPUPercent: process.CPUPercent, RSS: process.RSS, IntervalMillis: options.Interval.Milliseconds()}
					batch = append(batch, pipeline.Message{Kind: pipeline.KindProcessSample, TS: ts, ProcessSample: sample})
				}
			}
			next[result.TargetID] = result
		}
		if len(batch) > 0 {
			if err := emitter.EmitBatch(ctx, batch); err != nil {
				return err
			}
		}
		last = next
		if full {
			lastFull = at
		}
		return nil
	}
	runCollect := func(force, sampleProcesses bool) error {
		failure := collect(force, sampleProcesses)
		if failure == nil {
			consecutiveFailures = 0
			return nil
		}
		if ctx.Err() != nil || (!sourceFailed && errors.Is(failure, io.ErrClosedPipe)) {
			return failure
		}
		consecutiveFailures++
		options.Logger.Warn("Collection cycle failed; retrying next cycle", "consecutiveFailures", consecutiveFailures)
		return nil
	}
	var probeDone chan error
	var cancelProbes context.CancelFunc
	stopProbes := func() error {
		if cancelProbes != nil {
			cancelProbes()
			cancelProbes = nil
		}
		if probeDone != nil {
			failure := <-probeDone
			probeDone = nil
			return failure
		}
		return nil
	}
	startProbes := func() {
		probeCtx, stop := context.WithCancel(ctx)
		cancelProbes = stop
		probeDone = make(chan error, 1)
		done, targets := probeDone, activeTargets(active.Targets)
		go func() {
			failure := collector.RunProbes(probeCtx, targets, options.Probes, probeForwarder{emitter}, options.Clock)
			done <- failure
			if errors.Is(failure, io.ErrClosedPipe) {
				cancel()
			}
		}()
	}
	defer func() {
		cancel()
		if failure := stopProbes(); failure != nil && (err == nil || errors.Is(err, context.Canceled)) {
			err = failure
		}
		if parent.Err() != nil {
			err = nil
		}
	}()
	if err := runCollect(true, true); err != nil {
		return err
	}
	startProbes()
	for {
		select {
		case <-ctx.Done():
			return nil
		case <-processWake:
			processPending = true
		case <-processSnapshotTicks:
			rows, err := options.Processes.Snapshot(ctx)
			if err != nil {
				options.Logger.Warn("Full process snapshot refresh failed; retaining previous facts")
				continue
			}
			ports, err := options.Ports.ListeningTCP(ctx)
			if err != nil {
				options.Logger.Warn("Full process port snapshot refresh failed; retaining previous facts")
				continue
			}
			options.Snapshots.UpdateProcesses(options.Now().UTC().UnixMilli(), rows, ports)
		case <-processTicks:
			if processPending {
				processPending = false
				// Event-driven state checks must not add extra samples that carry the periodic interval.
				if err := runCollect(false, false); err != nil {
					return err
				}
			}
		case failure := <-probeDone:
			probeDone = nil
			if failure != nil {
				if errors.Is(failure, io.ErrClosedPipe) {
					return fmt.Errorf("探测消息接收端已关闭：%w", failure)
				}
				options.Logger.Warn("Probe forwarding failed; restarting next cycle")
			}
		case updated, ok := <-updates:
			if !ok {
				updates = nil
				continue
			}
			if updated == nil {
				return fmt.Errorf("配置订阅返回空快照")
			}
			if reflect.DeepEqual(active.Targets, updated.Targets) {
				continue
			}
			nextMatcher, err := match.New(processTargets(updated.Targets))
			if err != nil {
				return fmt.Errorf("更新监控目标匹配器失败：%w", err)
			}
			if err := stopProbes(); err != nil {
				if ctx.Err() != nil || errors.Is(err, io.ErrClosedPipe) {
					return fmt.Errorf("停止旧探测调度失败：%w", err)
				}
				options.Logger.Warn("Previous probe forwarding failed; applying updated configuration")
			}
			active, matcher = updated, nextMatcher
			if err := runCollect(true, true); err != nil {
				return err
			}
			startProbes()
		case <-ticker.Ticks():
			if probeDone == nil {
				startProbes()
			}
			if err := runCollect(false, true); err != nil {
				return err
			}
		}
	}
}

func sameTargetStatus(a, b match.Result) bool {
	if a.State != b.State || a.Process != b.Process || a.Port != b.Port || a.Reason != b.Reason || a.Service != b.Service || a.ServiceName != b.ServiceName || len(a.Processes) != len(b.Processes) || !slices.Equal(a.Ports, b.Ports) {
		return false
	}
	for i := range a.Processes {
		if a.Processes[i].Identity() != b.Processes[i].Identity() {
			return false
		}
	}
	return true
}
