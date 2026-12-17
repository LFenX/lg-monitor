// Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor

package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"

	"github.com/LFenX/lg-monitor/internal/collector"
)

// DeviceSnapshot is one computer's newest system sample and the newest one that carried process and container usage.
type DeviceSnapshot struct {
	Latest *collector.SystemMetrics
	Usage  *collector.SystemMetrics
}

// usageAge is how far back the usage sample may be; older lists describe a machine that has moved on.
const usageAge = 10 * 60 * 1000

type cachedDeviceUsage struct {
	checkedTS int64
	usage     *collector.SystemMetrics
}

func hasDeviceUsage(sample *collector.SystemMetrics) bool {
	return sample != nil && (len(sample.Top) > 0 || len(sample.Containers) > 0 || sample.ContainerError != "")
}

func (v *View) DeviceSnapshot(ctx context.Context, collectorID string) (DeviceSnapshot, error) {
	var result DeviceSnapshot
	read := func(query string, args ...any) (*collector.SystemMetrics, error) {
		var detail string
		err := v.db.QueryRowContext(ctx, query, args...).Scan(&detail)
		if errors.Is(err, sql.ErrNoRows) {
			return nil, nil
		}
		if err != nil {
			return nil, fmt.Errorf("读取设备指标失败：%w", err)
		}
		var value collector.SystemMetrics
		if err := json.Unmarshal([]byte(detail), &value); err != nil {
			return nil, fmt.Errorf("解码设备指标失败：%w", err)
		}
		return &value, nil
	}
	var err error
	if result.Latest, err = read(`SELECT detail FROM system_metrics WHERE collector_id=? ORDER BY ts DESC LIMIT 1`, collectorID); err != nil || result.Latest == nil {
		return result, err
	}
	if hasDeviceUsage(result.Latest) {
		copyUsage := *result.Latest
		result.Usage = &copyUsage
		v.storeDeviceUsage(collectorID, result.Latest.TS, result.Usage)
		return result, nil
	}
	cutoff := result.Latest.TS - usageAge
	v.deviceUsageMu.Lock()
	cached, ok := v.deviceUsage[collectorID]
	v.deviceUsageMu.Unlock()
	if ok && cached.checkedTS == result.Latest.TS {
		if cached.usage != nil && cached.usage.TS >= cutoff {
			copyUsage := *cached.usage
			result.Usage = &copyUsage
		}
		return result, nil
	}
	scanFrom := cutoff
	var fallback *collector.SystemMetrics
	if ok && cached.checkedTS < result.Latest.TS && cached.checkedTS >= cutoff {
		// Only inspect samples newer than our last check; fall back to the cached usage if none arrived.
		scanFrom = cached.checkedTS + 1
		if cached.usage != nil && cached.usage.TS >= cutoff {
			fallback = cached.usage
		}
	}
	result.Usage, err = read(`SELECT detail FROM system_metrics WHERE collector_id=? AND ts>=? AND ts<=? AND (json_extract(detail,'$.top') IS NOT NULL OR json_extract(detail,'$.containers') IS NOT NULL OR json_extract(detail,'$.containerError') IS NOT NULL) ORDER BY ts DESC LIMIT 1`, collectorID, scanFrom, result.Latest.TS)
	if err != nil {
		return result, err
	}
	if result.Usage == nil && fallback != nil {
		copyUsage := *fallback
		result.Usage = &copyUsage
	}
	v.storeDeviceUsage(collectorID, result.Latest.TS, result.Usage)
	return result, nil
}

func (v *View) storeDeviceUsage(collectorID string, checkedTS int64, usage *collector.SystemMetrics) {
	var stored *collector.SystemMetrics
	if usage != nil {
		copyUsage := *usage
		stored = &copyUsage
	}
	v.deviceUsageMu.Lock()
	if v.deviceUsage == nil {
		v.deviceUsage = map[string]cachedDeviceUsage{}
	}
	v.deviceUsage[collectorID] = cachedDeviceUsage{checkedTS: checkedTS, usage: stored}
	v.deviceUsageMu.Unlock()
}
