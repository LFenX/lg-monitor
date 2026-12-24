// Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor

package app

import (
	"log/slog"
	"maps"
	"sync"

	"github.com/LFenX/lg-monitor/internal/config"
	"github.com/LFenX/lg-monitor/internal/pipeline"
	"github.com/LFenX/lg-monitor/internal/rules"
	"github.com/LFenX/lg-monitor/internal/store"
)

type LivePublisher interface{ Publish(string, any) error }

type apiEvents struct {
	publisher   LivePublisher
	logger      *slog.Logger
	onChange    func()
	mu          sync.Mutex
	states      map[targetKey]targetEventState
	probes      map[probeEventKey]probeEventState
	paused      map[string]bool
	pausedReady bool
}
type targetEventState struct{ state, reason, process, port, service string }
type probeEventKey struct {
	collector, target string
	probe             int
}
type probeEventState struct {
	ok  bool
	err string
}

func (e *apiEvents) Pause(state store.NotificationPause) { e.publish("pause", state) }

func newAPIEvents(publisher LivePublisher, logger *slog.Logger) *apiEvents {
	return &apiEvents{
		publisher: publisher,
		logger:    logger,
		states:    map[targetKey]targetEventState{},
		probes:    map[probeEventKey]probeEventState{},
		paused:    map[string]bool{},
	}
}

// SyncConfig clears cached live state for paused targets so resuming emits fresh transitions,
// and broadcasts a target change whenever any target's pause flag flips.
func (e *apiEvents) SyncConfig(cfg *config.Config) {
	if cfg == nil {
		return
	}
	nextPaused := make(map[string]bool)
	for _, target := range cfg.Targets {
		if target.Paused {
			nextPaused[target.ID] = true
		}
	}
	e.mu.Lock()
	for key := range e.states {
		if nextPaused[key.target] || e.paused[key.target] {
			delete(e.states, key)
		}
	}
	for key := range e.probes {
		if nextPaused[key.target] || e.paused[key.target] {
			delete(e.probes, key)
		}
	}
	changed := e.pausedReady && !maps.Equal(e.paused, nextPaused)
	e.paused = nextPaused
	e.pausedReady = true
	e.mu.Unlock()
	if changed {
		e.publish("target", map[string]any{"kind": "pause"})
		if e.onChange != nil {
			e.onChange()
		}
	}
}

func (e *apiEvents) SetOnChange(fn func()) {
	e.onChange = fn
}

func (e *apiEvents) publish(name string, value any) {
	if err := e.publisher.Publish(name, value); err != nil {
		e.logger.Warn("Live event was not published", "kind", name)
	}
}

type sampleSubscriberCheck interface {
	HasSampleSubscribers() bool
}

func (e *apiEvents) Sample(message pipeline.Message) {
	if check, ok := e.publisher.(sampleSubscriberCheck); !ok || check.HasSampleSubscribers() {
		e.publish("sample", message)
	}
	if message.Kind == pipeline.KindJobEvent {
		if message.JobEvent != nil {
			e.mu.Lock()
			paused := e.paused[message.JobEvent.JobID]
			e.mu.Unlock()
			if paused {
				return
			}
		}
		e.publish("target", message)
		if e.onChange != nil {
			e.onChange()
		}
		return
	}
	if status := message.TargetStatus; status != nil {
		state := targetEventState{status.State, status.Reason, status.Process, status.Port, status.Service}
		key := targetKey{message.CollectorID, status.TargetID}
		e.mu.Lock()
		if e.paused[status.TargetID] {
			e.mu.Unlock()
			return
		}
		previous, exists := e.states[key]
		e.states[key] = state
		e.mu.Unlock()
		if !exists || previous != state {
			e.publish("target", message)
			if e.onChange != nil {
				e.onChange()
			}
		}
	}
	if probe := message.ProbeResult; probe != nil {
		state := probeEventState{ok: probe.OK, err: probe.Error}
		key := probeEventKey{collector: message.CollectorID, target: probe.TargetID, probe: probe.Probe}
		e.mu.Lock()
		if e.paused[probe.TargetID] {
			e.mu.Unlock()
			return
		}
		previous, exists := e.probes[key]
		e.probes[key] = state
		e.mu.Unlock()
		if !exists || previous != state {
			e.publish("target", message)
			if e.onChange != nil {
				e.onChange()
			}
		}
	}
}

func (e *apiEvents) Transition(alert rules.Alert, event rules.Event) {
	e.publish("alert", struct {
		Alert rules.Alert `json:"alert"`
		Event rules.Event `json:"event"`
	}{alert, event})
}
