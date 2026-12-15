// Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor

package collector

import (
	"context"
	"fmt"
	"runtime"
	"sync"
	"time"

	"github.com/LFenX/lg-monitor/internal/androidrt"
	"github.com/shirou/gopsutil/v4/cpu"
	"github.com/shirou/gopsutil/v4/disk"
	"github.com/shirou/gopsutil/v4/host"
	"github.com/shirou/gopsutil/v4/load"
	"github.com/shirou/gopsutil/v4/mem"
	gnet "github.com/shirou/gopsutil/v4/net"
)

var (
	diskPartsMu    sync.Mutex
	diskPartsCache []string
	diskPartsAt    time.Time
)

const diskPartitionsTTL = 30 * time.Second

func cachedMountpoints(ctx context.Context) ([]string, error) {
	now := time.Now()
	diskPartsMu.Lock()
	if len(diskPartsCache) > 0 && now.Sub(diskPartsAt) < diskPartitionsTTL {
		out := diskPartsCache
		diskPartsMu.Unlock()
		return out, nil
	}
	diskPartsMu.Unlock()

	partitions, err := disk.PartitionsWithContext(ctx, false)
	if err != nil {
		return nil, err
	}
	seen := make(map[string]bool, len(partitions))
	mounts := make([]string, 0, len(partitions))
	for _, partition := range partitions {
		if seen[partition.Mountpoint] {
			continue
		}
		seen[partition.Mountpoint] = true
		mounts = append(mounts, partition.Mountpoint)
	}
	diskPartsMu.Lock()
	diskPartsCache = mounts
	diskPartsAt = now
	diskPartsMu.Unlock()
	return mounts, nil
}

func (nativeMetrics) Read(ctx context.Context) (rawSystemMetrics, error) {
	if androidrt.IsAndroid() {
		return readAndroidMetrics(ctx)
	}
	var result rawSystemMetrics
	// Fetch per-core CPU times once and sum for aggregate total/idle, avoiding a second kernel/procfs call.
	if cores, err := cpu.TimesWithContext(ctx, true); err == nil && len(cores) > 0 {
		result.CPUCores = len(cores)
		var totalSum, idleSum float64
		if len(cores) > 1 {
			result.coreTotal = make([]float64, 0, len(cores))
			result.coreIdle = make([]float64, 0, len(cores))
		}
		for _, core := range cores {
			t := core.Total()
			idle := core.Idle + core.Iowait
			totalSum += t
			idleSum += idle
			if len(cores) > 1 {
				result.coreTotal = append(result.coreTotal, t)
				result.coreIdle = append(result.coreIdle, idle)
			}
		}
		result.cpuTotal, result.cpuIdle = totalSum, idleSum
	} else {
		times, err := cpu.TimesWithContext(ctx, false)
		if err != nil {
			return result, fmt.Errorf("读取 CPU 时间失败：%w", err)
		}
		if len(times) != 1 {
			return result, fmt.Errorf("CPU 时间未返回整机汇总")
		}
		result.cpuTotal, result.cpuIdle = times[0].Total(), times[0].Idle+times[0].Iowait
		if count, err := cpu.CountsWithContext(ctx, true); err == nil {
			result.CPUCores = count
		}
	}
	if runtime.GOOS != "windows" {
		if average, err := load.AvgWithContext(ctx); err == nil {
			result.Load1, result.Load5, result.Load15 = average.Load1, average.Load5, average.Load15
		}
	}
	if swap, err := mem.SwapMemoryWithContext(ctx); err == nil {
		result.SwapTotal, result.SwapUsed, result.SwapPercent = swap.Total, swap.Used, swap.UsedPercent
	}
	memory, err := mem.VirtualMemoryWithContext(ctx)
	if err != nil {
		return result, fmt.Errorf("读取物理内存失败：%w", err)
	}
	result.MemoryTotal, result.MemoryUsed, result.MemoryAvailable, result.MemoryPercent = memory.Total, memory.Used, memory.Available, memory.UsedPercent
	result.MemoryCached = memory.Cached + memory.Buffers
	result.UptimeSeconds, err = host.UptimeWithContext(ctx)
	if err != nil {
		return result, fmt.Errorf("读取开机时长失败：%w", err)
	}
	mounts, err := cachedMountpoints(ctx)
	if err != nil {
		return result, fmt.Errorf("读取磁盘分区失败：%w", err)
	}
	for _, mount := range mounts {
		usage, err := disk.UsageWithContext(ctx, mount)
		if err != nil {
			result.Errors = append(result.Errors, "磁盘 "+mount+" 容量读取失败，请检查可用性与权限")
			continue
		}
		result.Disks = append(result.Disks, DiskMetrics{Path: mount, Total: usage.Total, Used: usage.Used, Free: usage.Free, UsedPercent: usage.UsedPercent})
	}
	networks, err := gnet.IOCountersWithContext(ctx, true)
	if err != nil {
		return result, fmt.Errorf("读取网卡计数失败：%w", err)
	}
	for _, network := range networks {
		// Skip permanently idle virtual/disconnected adapters that otherwise multiply metric_minute rows.
		if network.BytesSent == 0 && network.BytesRecv == 0 {
			continue
		}
		result.Networks = append(result.Networks, NetworkMetrics{Name: network.Name, BytesSent: network.BytesSent, BytesReceived: network.BytesRecv})
	}
	return result, nil
}
