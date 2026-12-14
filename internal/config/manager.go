// Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor

package config

import (
	"context"
	"fmt"
	"log/slog"
	"maps"
	"reflect"
	"slices"
	"sync"
	"sync/atomic"
)

type ChangeSource interface {
	Changes() <-chan struct{}
	Errors() <-chan error
	Close() error
}

type Manager struct {
	loader      Loader
	logger      *slog.Logger
	reloadMu    sync.Mutex
	mu          sync.RWMutex
	active      *Config
	subscribers map[chan *Config]struct{}
}

var configRevision atomic.Uint64

func NewManager(loader Loader, logger *slog.Logger) (*Manager, error) {
	initial, err := loader.Load()
	if err != nil {
		return nil, fmt.Errorf("加载初始配置失败：%w", err)
	}
	if logger == nil {
		logger = slog.Default()
	}
	initial.revision = configRevision.Add(1)
	return &Manager{loader: loader, logger: logger, active: initial, subscribers: make(map[chan *Config]struct{})}, nil
}

func (m *Manager) Subscribe(ctx context.Context) <-chan *Config {
	updates := make(chan *Config, 1)
	m.mu.Lock()
	if ctx.Err() != nil {
		close(updates)
		m.mu.Unlock()
		return updates
	}
	m.subscribers[updates] = struct{}{}
	updates <- m.active.clone()
	m.mu.Unlock()
	go func() {
		<-ctx.Done()
		m.mu.Lock()
		delete(m.subscribers, updates)
		close(updates)
		m.mu.Unlock()
	}()
	return updates
}

func (m *Manager) Snapshot() *Config {
	m.mu.RLock()
	defer m.mu.RUnlock()
	return m.active.clone()
}

// SameRevision lets readers compare snapshots while the manager still returns isolated copies.
func (c *Config) SameRevision(other *Config) bool {
	return c == other || c != nil && other != nil && c.revision != 0 && c.revision == other.revision
}

func (m *Manager) Reload() error {
	m.reloadMu.Lock()
	defer m.reloadMu.Unlock()
	updated, err := m.loader.Load()
	if err != nil {
		m.logger.Error("Configuration reload failed; keeping the previous snapshot", "error", err)
		return fmt.Errorf("重新加载配置失败，已保留旧配置：%w", err)
	}
	m.publish(updated)
	m.logger.Info("Configuration reloaded")
	return nil
}

func (m *Manager) reloadIfChanged() error {
	m.reloadMu.Lock()
	defer m.reloadMu.Unlock()
	updated, err := m.loader.Load()
	if err != nil {
		m.logger.Error("Configuration reload failed; keeping the previous snapshot", "error", err)
		return fmt.Errorf("重新加载配置失败，已保留旧配置：%w", err)
	}
	if !m.publishIfChanged(updated) {
		return nil
	}
	m.logger.Info("Configuration reloaded")
	return nil
}

func (m *Manager) Apply(updated *Config) error {
	m.reloadMu.Lock()
	defer m.reloadMu.Unlock()
	if err := Validate(updated); err != nil {
		return fmt.Errorf("应用配置失败，已保留旧配置：%w", err)
	}
	m.publish(updated.clone())
	return nil
}

func sameConfigContent(a, b *Config) bool {
	if a == nil || b == nil {
		return false
	}
	// Compare logical configuration fields (ignoring revision and raw YAML AST nodes) so
	// Editor.apply -> fsnotify echo reloads do not broadcast redundant subscriber rebuilds.
	return reflect.DeepEqual(a.Targets, b.Targets) &&
		reflect.DeepEqual(a.Rules, b.Rules) &&
		reflect.DeepEqual(a.Boards, b.Boards) &&
		reflect.DeepEqual(a.Notifiers, b.Notifiers) &&
		reflect.DeepEqual(a.FeishuApps, b.FeishuApps) &&
		reflect.DeepEqual(a.Settings, b.Settings) &&
		reflect.DeepEqual(a.Templates, b.Templates) &&
		reflect.DeepEqual(a.Dashboards, b.Dashboards) &&
		reflect.DeepEqual(a.DashboardStates, b.DashboardStates) &&
		reflect.DeepEqual(a.Docs, b.Docs)
}

func (m *Manager) publishIfChanged(updated *Config) bool {
	m.mu.Lock()
	updated.preserveDashboards(m.active)
	if sameConfigContent(m.active, updated) {
		m.mu.Unlock()
		return false
	}
	updated.revision = configRevision.Add(1)
	m.active = updated
	for subscriber := range m.subscribers {
		select {
		case <-subscriber:
		default:
		}
		subscriber <- updated.clone()
	}
	m.mu.Unlock()
	return true
}

func (m *Manager) publish(updated *Config) {
	m.mu.Lock()
	updated.preserveDashboards(m.active)
	updated.revision = configRevision.Add(1)
	m.active = updated
	for subscriber := range m.subscribers {
		// Subscribers rebuild from a complete snapshot, so only the newest revision matters.
		select {
		case <-subscriber:
		default:
		}
		subscriber <- updated.clone()
	}
	m.mu.Unlock()
}

func (m *Manager) Watch(ctx context.Context, source ChangeSource) (err error) {
	defer func() {
		if closeErr := source.Close(); closeErr != nil && err == nil {
			err = fmt.Errorf("关闭配置监听失败：%w", closeErr)
		}
	}()
	changes, sourceErrors := source.Changes(), source.Errors()
	for changes != nil || sourceErrors != nil {
		select {
		case <-ctx.Done():
			return nil
		case _, ok := <-changes:
			if !ok {
				changes = nil
				continue
			}
			// A rejected reload must not stop the watcher from accepting the next fix.
			_ = m.reloadIfChanged()
		case failure, ok := <-sourceErrors:
			if !ok {
				sourceErrors = nil
				continue
			}
			m.logger.Error("Configuration watcher error; keeping the previous snapshot", "error", failure)
		}
	}
	return nil
}

func (c *Config) clone() *Config {
	copy := *c
	copy.Settings.ProgramNames = slices.Clone(c.Settings.ProgramNames)
	copy.Settings.CollectorMonitors = slices.Clone(c.Settings.CollectorMonitors)
	for i := range copy.Settings.CollectorMonitors {
		if copy.Settings.CollectorMonitors[i].Enabled != nil {
			v := *copy.Settings.CollectorMonitors[i].Enabled
			copy.Settings.CollectorMonitors[i].Enabled = &v
		}
	}
	copy.Settings.LAN.WebBoards = slices.Clone(c.Settings.LAN.WebBoards)
	copy.Settings.LAN.Peers = slices.Clone(c.Settings.LAN.Peers)
	copy.Settings.LAN.WebServices = maps.Clone(c.Settings.LAN.WebServices)
	copy.Settings.LAN.WebDeviceBoards = maps.Clone(c.Settings.LAN.WebDeviceBoards)
	copy.Settings.LAN.WebDeviceServices = maps.Clone(c.Settings.LAN.WebDeviceServices)
	for device, ids := range copy.Settings.LAN.WebDeviceBoards {
		copy.Settings.LAN.WebDeviceBoards[device] = slices.Clone(ids)
	}
	for board, ids := range copy.Settings.LAN.WebServices {
		copy.Settings.LAN.WebServices[board] = slices.Clone(ids)
	}
	for device, boardMap := range copy.Settings.LAN.WebDeviceServices {
		clonedBoards := maps.Clone(boardMap)
		for board, ids := range clonedBoards {
			clonedBoards[board] = slices.Clone(ids)
		}
		copy.Settings.LAN.WebDeviceServices[device] = clonedBoards
	}
	copy.Settings.RemoteOperations.Services = slices.Clone(c.Settings.RemoteOperations.Services)
	copy.Boards = slices.Clone(c.Boards)
	for i := range copy.Boards {
		copy.Boards[i].Monitors = slices.Clone(copy.Boards[i].Monitors)
		copy.Boards[i].Cards = maps.Clone(copy.Boards[i].Cards)
	}
	copy.Targets = slices.Clone(c.Targets)
	copy.Docs = maps.Clone(c.Docs)
	for i := range copy.Targets {
		target := &copy.Targets[i]
		if target.Source != nil {
			value := *target.Source
			target.Source = &value
		}
		target.Probes, target.Tags, target.Depends = slices.Clone(target.Probes), slices.Clone(target.Tags), slices.Clone(target.Depends)
		for j := range target.Probes {
			target.Probes[j].Args = slices.Clone(target.Probes[j].Args)
			if target.Probes[j].KeywordAbsent != nil {
				value := *target.Probes[j].KeywordAbsent
				target.Probes[j].KeywordAbsent = &value
			}
		}
		if target.Match.Port != nil {
			port := *target.Match.Port
			target.Match.Port = &port
		}
		if target.EventLog != nil {
			value := *target.EventLog
			value.IDs, value.Levels = slices.Clone(value.IDs), slices.Clone(value.Levels)
			target.EventLog = &value
		}
		if target.Job != nil {
			value := *target.Job
			value.Stages, value.Production = slices.Clone(value.Stages), slices.Clone(value.Production)
			for k := range value.Stages {
				if value.Stages[k].Critical != nil {
					b := *value.Stages[k].Critical
					value.Stages[k].Critical = &b
				}
				if value.Stages[k].Receipt != nil {
					b := *value.Stages[k].Receipt
					value.Stages[k].Receipt = &b
				}
			}
			value.Schedule.Days, value.Schedule.Skip = slices.Clone(value.Schedule.Days), slices.Clone(value.Schedule.Skip)
			target.Job = &value
		}
	}
	copy.Rules = slices.Clone(c.Rules)
	for i := range copy.Rules {
		copy.Rules[i].Notify = slices.Clone(copy.Rules[i].Notify)
		if copy.Rules[i].Threshold != nil {
			value := *copy.Rules[i].Threshold
			copy.Rules[i].Threshold = &value
		}
		if copy.Rules[i].Probe != nil {
			value := *copy.Rules[i].Probe
			copy.Rules[i].Probe = &value
		}
		if copy.Rules[i].Count != nil {
			value := *copy.Rules[i].Count
			copy.Rules[i].Count = &value
		}
	}
	copy.FeishuApps, copy.Notifiers = slices.Clone(c.FeishuApps), slices.Clone(c.Notifiers)
	for i := range copy.Notifiers {
		if copy.Notifiers[i].Enabled != nil {
			v := *copy.Notifiers[i].Enabled
			copy.Notifiers[i].Enabled = &v
		}
		if copy.Notifiers[i].NotifyResolved != nil {
			v := *copy.Notifiers[i].NotifyResolved
			copy.Notifiers[i].NotifyResolved = &v
		}
		if copy.Notifiers[i].QuietHours != nil {
			v := *copy.Notifiers[i].QuietHours
			copy.Notifiers[i].QuietHours = &v
		}
		if filter := copy.Notifiers[i].Filter; filter != nil {
			value := *filter
			value.Severity, value.Tags, value.Collectors = slices.Clone(filter.Severity), slices.Clone(filter.Tags), slices.Clone(filter.Collectors)
			copy.Notifiers[i].Filter = &value
		}
	}
	copy.Templates = slices.Clone(c.Templates)
	copy.Dashboards = slices.Clone(c.Dashboards)
	for i := range copy.Dashboards {
		copy.Dashboards[i].Panels = slices.Clone(copy.Dashboards[i].Panels)
		for j := range copy.Dashboards[i].Panels {
			p := &copy.Dashboards[i].Panels[j]
			if p.Max != nil {
				v := *p.Max
				p.Max = &v
			}
			if p.Warn != nil {
				v := *p.Warn
				p.Warn = &v
			}
			if p.Critical != nil {
				v := *p.Critical
				p.Critical = &v
			}
		}
	}
	copy.DashboardStates = slices.Clone(c.DashboardStates)
	for i := range copy.DashboardStates {
		state := &copy.DashboardStates[i]
		state.Panels = slices.Clone(state.Panels)
		state.Issues = slices.Clone(state.Issues)
		if state.Error != nil {
			message := *state.Error
			state.Error = &message
		}
		for j := range state.Panels {
			state.Panels[j].Parameters = slices.Clone(state.Panels[j].Parameters)
			if state.Panels[j].Error != nil {
				message := *state.Panels[j].Error
				state.Panels[j].Error = &message
			}
		}
	}
	for i := range copy.Templates {
		template := &copy.Templates[i]
		template.Colors = maps.Clone(template.Colors)
		template.Fields = slices.Clone(template.Fields)
		template.ExtraFields = slices.Clone(template.ExtraFields)
		template.Buttons = slices.Clone(template.Buttons)
		if template.Mention != nil {
			template.Mention = cloneJSON(template.Mention).(map[string]any)
		}
		template.Raw = cloneJSON(template.Raw)
	}
	return &copy
}

func cloneJSON(value any) any {
	switch value := value.(type) {
	case map[string]any:
		result := make(map[string]any, len(value))
		for key, item := range value {
			result[key] = cloneJSON(item)
		}
		return result
	case []any:
		result := make([]any, len(value))
		for i, item := range value {
			result[i] = cloneJSON(item)
		}
		return result
	default:
		return value
	}
}
