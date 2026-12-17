// Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor

package app

import (
	"encoding/binary"
	"slices"

	"github.com/LFenX/lg-monitor/internal/config"
)

const (
	historyHourMS       = int64(3600 * 1000)
	historyOverlapMS    = int64(5000)
	historyMaxCacheByte = 8 * 1024 * 1024
	historyMaxDeltaMS   = int64(6 * 3600 * 1000)
)

type healthWriteTracker interface {
	HealthWriteWatermark(sinceSeq uint64) (minTS int64, curSeq uint64, ok bool)
}

var historyCodeState = [3]string{"down", "unknown", "up"}

func encodeHistoryState(state string) uint8 {
	switch state {
	case "down":
		return 0
	case "up":
		return 2
	default:
		return 1
	}
}

func floorHistoryHour(ts int64) int64 {
	if ts >= 0 {
		return (ts / historyHourMS) * historyHourMS
	}
	return ((ts - historyHourMS + 1) / historyHourMS) * historyHourMS
}

// historyChunk stores up to one hour of ascending (ts, state) samples as delta-varints
// (~3 bytes/sample), keeping 24h of monitoring history in a few hundred KB of RAM.
type historyChunk struct {
	hour    int64
	firstTS int64
	lastTS  int64
	buf     []byte
}

type collectorHistorySeries struct {
	chunks []historyChunk
}

func (s *collectorHistorySeries) appendSample(ts int64, code uint8, totalBytes *int) bool {
	hour := floorHistoryHour(ts)
	if len(s.chunks) == 0 || s.chunks[len(s.chunks)-1].hour < hour {
		var chunk historyChunk
		chunk.hour = hour
		chunk.firstTS = ts
		chunk.lastTS = ts
		chunk.buf = binary.AppendUvarint(nil, uint64(code))
		*totalBytes += len(chunk.buf)
		s.chunks = append(s.chunks, chunk)
		return true
	}
	last := &s.chunks[len(s.chunks)-1]
	if last.hour > hour || ts < last.lastTS {
		return false
	}
	if ts == last.lastTS {
		// Identical timestamp cannot occur after trimming >= queryFrom; keep existing entry.
		return true
	}
	oldLen := len(last.buf)
	delta := uint64(ts - last.lastTS)
	last.buf = binary.AppendUvarint(last.buf, (delta<<2)|uint64(code))
	last.lastTS = ts
	*totalBytes += len(last.buf) - oldLen
	return true
}

func (s *collectorHistorySeries) trimFrom(cutoff int64, totalBytes *int) {
	for len(s.chunks) > 0 && s.chunks[len(s.chunks)-1].firstTS >= cutoff {
		*totalBytes -= len(s.chunks[len(s.chunks)-1].buf)
		s.chunks[len(s.chunks)-1] = historyChunk{}
		s.chunks = s.chunks[:len(s.chunks)-1]
	}
	if len(s.chunks) == 0 {
		return
	}
	last := &s.chunks[len(s.chunks)-1]
	if last.lastTS < cutoff {
		return
	}
	pos := 0
	ts := last.firstTS
	prevTS := last.firstTS
	for pos < len(last.buf) {
		val, n := binary.Uvarint(last.buf[pos:])
		if n <= 0 {
			break
		}
		if pos > 0 {
			ts += int64(val >> 2)
		}
		if ts >= cutoff {
			*totalBytes -= len(last.buf) - pos
			last.buf = last.buf[:pos]
			last.lastTS = prevTS
			return
		}
		prevTS = ts
		pos += n
	}
}

func (s *collectorHistorySeries) pruneBefore(minKeepTS int64, totalBytes *int) {
	drop := 0
	for drop < len(s.chunks) && s.chunks[drop].lastTS < minKeepTS {
		*totalBytes -= len(s.chunks[drop].buf)
		drop++
	}
	if drop == 0 {
		return
	}
	kept := copy(s.chunks, s.chunks[drop:])
	for i := kept; i < len(s.chunks); i++ {
		s.chunks[i] = historyChunk{}
	}
	s.chunks = s.chunks[:kept]
}

func (s *collectorHistorySeries) visit(fn func(ts int64, state string)) {
	for i := range s.chunks {
		chunk := &s.chunks[i]
		if len(chunk.buf) == 0 {
			continue
		}
		pos := 0
		ts := chunk.firstTS
		for pos < len(chunk.buf) {
			val, n := binary.Uvarint(chunk.buf[pos:])
			if n <= 0 {
				break
			}
			if pos > 0 {
				ts += int64(val >> 2)
			}
			code := val & 3
			if code > 2 {
				code = 1
			}
			fn(ts, historyCodeState[code])
			pos += n
		}
	}
}

// historyTimeline maintains a bounded rolling 24h sample cache per (source, target, collector)
// so periodic monitor refreshes only scan newly arrived seconds instead of all 24 hours.
type historyTimeline struct {
	cfg        *config.Config
	healthSeq  uint64
	lastUntil  int64
	seededFrom map[string]int64
	// sources[source][targetID][collectorID]
	sources    map[string]map[string]map[string]*collectorHistorySeries
	totalBytes int
}

func newHistoryTimeline(cfg *config.Config, healthSeq uint64, lastUntil int64) *historyTimeline {
	return &historyTimeline{
		cfg:        cfg,
		healthSeq:  healthSeq,
		lastUntil:  lastUntil,
		seededFrom: map[string]int64{},
		sources:    map[string]map[string]map[string]*collectorHistorySeries{},
	}
}

func (t *historyTimeline) append(source, targetID, collectorID string, ts int64, state string) bool {
	byTarget := t.sources[source]
	if byTarget == nil {
		byTarget = map[string]map[string]*collectorHistorySeries{}
		t.sources[source] = byTarget
	}
	byCollector := byTarget[targetID]
	if byCollector == nil {
		byCollector = map[string]*collectorHistorySeries{}
		byTarget[targetID] = byCollector
	}
	series := byCollector[collectorID]
	if series == nil {
		series = &collectorHistorySeries{}
		byCollector[collectorID] = series
	}
	ok := series.appendSample(ts, encodeHistoryState(state), &t.totalBytes)
	return ok && t.totalBytes <= historyMaxCacheByte
}

func (t *historyTimeline) trimSource(source string, cutoff int64) {
	byTarget := t.sources[source]
	for targetID, byCollector := range byTarget {
		for collectorID, series := range byCollector {
			series.trimFrom(cutoff, &t.totalBytes)
			if len(series.chunks) == 0 {
				delete(byCollector, collectorID)
			}
		}
		if len(byCollector) == 0 {
			delete(byTarget, targetID)
		}
	}
}

func (t *historyTimeline) pruneSource(source string, minKeepTS int64) {
	byTarget := t.sources[source]
	for targetID, byCollector := range byTarget {
		for collectorID, series := range byCollector {
			series.pruneBefore(minKeepTS, &t.totalBytes)
			if len(series.chunks) == 0 {
				delete(byCollector, collectorID)
			}
		}
		if len(byCollector) == 0 {
			delete(byTarget, targetID)
		}
	}
}

func (t *historyTimeline) visitTarget(source, targetID string, fn func(collectorID string, ts int64, state string)) {
	byCollector := t.sources[source][targetID]
	if len(byCollector) == 0 {
		return
	}
	collectors := make([]string, 0, len(byCollector))
	for collectorID := range byCollector {
		collectors = append(collectors, collectorID)
	}
	slices.Sort(collectors)
	for _, collectorID := range collectors {
		byCollector[collectorID].visit(func(ts int64, state string) {
			fn(collectorID, ts, state)
		})
	}
}
