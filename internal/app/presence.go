// Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor

package app

import (
	"context"
	"time"

	"github.com/LFenX/lg-monitor/internal/api"
	"github.com/LFenX/lg-monitor/internal/pipeline"
	"github.com/LFenX/lg-monitor/internal/rules"
	"github.com/LFenX/lg-monitor/internal/store"
	"github.com/LFenX/lg-monitor/internal/transport"
)

// collectorDetail carries CollectorRecord metadata alongside presence so ListCollectors and devices()
// avoid N+1 Read.Collector queries per collector.
type collectorDetail struct {
	rules.CollectorPresence
	Version       string
	ClockOffsetMS int64
	Cache         *pipeline.CacheUsage
}

type collectorDetailSource interface {
	CollectorDetails(context.Context) ([]collectorDetail, error)
}

type pairedPresence struct {
	pairs transport.PairRepository
	db    presenceMetadata
	// read lists collectors from a read-only connection: the store's own connection is the writer's, and every
	// page request needs this list, so reading it there queued pages behind sample batches and maintenance.
	read      collectorRows
	link      *transport.Receiver
	now       func() time.Time
	startedAt int64
}

type collectorRows interface {
	Collectors(context.Context) ([]store.CollectorRecord, error)
}

type presenceMetadata interface {
	Collectors(context.Context) ([]store.CollectorRecord, error)
	Collector(context.Context, string) (store.CollectorRecord, bool, error)
	EnsureCollector(context.Context, store.CollectorRecord) error
}

func (s pairedPresence) ClockOffset(id string) int64 { return s.link.ClockOffset(id) }

func (s pairedPresence) Capabilities(id string) ([]string, bool) { return s.link.Capabilities(id) }

func (s pairedPresence) ConfigState(id string) transport.CollectorConfigState {
	return s.link.ConfigState(id)
}

type collectorConfigurationSource interface {
	ConfigState(string) transport.CollectorConfigState
}

func (b *APIBackend) collectorConfiguration(id string) api.CollectorConfigState {
	state := transport.AwaitingCollectorConfig()
	if source, ok := b.options.Collectors.(collectorConfigurationSource); ok {
		state = source.ConfigState(id)
	}
	return api.CollectorConfigState{State: state.State, Version: state.Version, Message: state.Message}
}

func (s pairedPresence) CollectorDetails(ctx context.Context) ([]collectorDetail, error) {
	paired, err := s.pairs.List(ctx)
	if err != nil {
		return nil, err
	}
	items := make([]collectorDetail, 0, len(paired))
	active := false
	for _, identity := range paired {
		active = active || !identity.Revoked
	}
	if !active {
		return items, nil
	}
	var reader collectorRows = s.db
	if s.read != nil {
		reader = s.read
	}
	rows, err := reader.Collectors(ctx)
	if err != nil {
		return nil, err
	}
	metadataByID := make(map[string]store.CollectorRecord, len(rows))
	for _, row := range rows {
		metadataByID[row.ID] = row
	}
	for _, identity := range paired {
		if identity.Revoked {
			continue
		}
		metadata, found := metadataByID[identity.ID]
		if !found {
			metadata = store.CollectorRecord{ID: identity.ID, Hostname: identity.Hostname, FirstSeen: identity.IssuedAt, LastSeen: identity.IssuedAt}
			if err := s.db.EnsureCollector(ctx, metadata); err != nil {
				return nil, err
			}
			metadata, _, err = s.db.Collector(ctx, identity.ID)
			if err != nil {
				return nil, err
			}
		}
		lastSeen := max(identity.IssuedAt, metadata.LastSeen)
		hostname := metadata.Hostname
		if hostname == "" {
			hostname = identity.Hostname
		}
		// Older versions used sample timestamps here; a future sample must not hide an absent collector forever.
		if lastSeen > s.now().UnixMilli() {
			lastSeen = s.startedAt
		}
		items = append(items, collectorDetail{
			CollectorPresence: rules.CollectorPresence{ID: identity.ID, Hostname: hostname, LastSeen: lastSeen, Connected: s.link.Connected(identity.ID)},
			Version:           metadata.Version,
			ClockOffsetMS:     metadata.ClockOffsetMS,
			Cache:             metadata.Cache,
		})
	}
	return items, nil
}

func (s pairedPresence) Collectors(ctx context.Context) ([]rules.CollectorPresence, error) {
	details, err := s.CollectorDetails(ctx)
	if err != nil {
		return nil, err
	}
	items := make([]rules.CollectorPresence, len(details))
	for i, d := range details {
		items[i] = d.CollectorPresence
	}
	return items, nil
}
