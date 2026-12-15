// Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor

package collector

import (
	"context"
	"encoding/json"
	"math"
	"os"
	"runtime"
	"strings"
	"sync/atomic"

	"github.com/LFenX/lg-monitor/internal/androidrt"
	"github.com/shirou/gopsutil/v4/cpu"
	"github.com/shirou/gopsutil/v4/disk"
	"github.com/shirou/gopsutil/v4/host"
	"github.com/shirou/gopsutil/v4/load"
	"github.com/shirou/gopsutil/v4/mem"
	gnet "github.com/shirou/gopsutil/v4/net"
)

// androidHostTelemetry mirrors the JSON written periodically by the Android Kotlin host
// using official non-root Android APIs (ActivityManager, StatFs, TrafficStats, SystemClock).
type androidHostTelemetry struct {
	CPUCores        int              `json:"cpuCores"`
	CPUTotal        float64          `json:"cpuTotal"`
	CPUIdle         float64          `json:"cpuIdle"`
	MemoryTotal     uint64           `json:"memoryTotal"`
	MemoryUsed      uint64           `json:"memoryUsed"`
	MemoryAvailable uint64           `json:"memoryAvailable"`
	SwapTotal       uint64           `json:"swapTotal"`
	SwapUsed        uint64           `json:"swapUsed"`
	UptimeSeconds   uint64           `json:"uptimeSeconds"`
	Disks           []DiskMetrics    `json:"disks"`
	Networks        []NetworkMetrics `json:"networks"`
}

func readAndroidTelemetryFile(path string) (androidHostTelemetry, bool) {
	if path == "" {
		return androidHostTelemetry{}, false
	}
	raw, err := os.ReadFile(path)
	if err != nil || len(raw) == 0 || len(raw) > 256*1024 {
		return androidHostTelemetry{}, false
	}
	var snap androidHostTelemetry
	if err := json.Unmarshal(raw, &snap); err != nil {
		return androidHostTelemetry{}, false
	}
	return snap, true
}

func applyAndroidTelemetry(result *rawSystemMetrics, snap androidHostTelemetry) {
	if snap.CPUCores > 0 && result.CPUCores == 0 {
		result.CPUCores = snap.CPUCores
	}
	if result.cpuTotal == 0 && snap.CPUTotal > 0 && !math.IsNaN(snap.CPUTotal) && !math.IsInf(snap.CPUTotal, 0) &&
		snap.CPUIdle >= 0 && !math.IsNaN(snap.CPUIdle) && !math.IsInf(snap.CPUIdle, 0) {
		result.cpuTotal = snap.CPUTotal
		result.cpuIdle = snap.CPUIdle
	}
	if snap.MemoryTotal > 0 {
		result.MemoryTotal = snap.MemoryTotal
		avail := snap.MemoryAvailable
		if avail > snap.MemoryTotal {
			avail = snap.MemoryTotal
		}
		used := snap.MemoryUsed
		if used == 0 || used > snap.MemoryTotal {
			used = snap.MemoryTotal - avail
		}
		result.MemoryAvailable = avail
		result.MemoryUsed = used
		result.MemoryPercent = max(0, min(100, 100*float64(used)/float64(snap.MemoryTotal)))
	}
	if snap.SwapTotal > 0 && snap.SwapUsed <= snap.SwapTotal {
		result.SwapTotal = snap.SwapTotal
		result.SwapUsed = snap.SwapUsed
		result.SwapPercent = max(0, min(100, 100*float64(snap.SwapUsed)/float64(snap.SwapTotal)))
	}
	if snap.UptimeSeconds > 0 {
		result.UptimeSeconds = snap.UptimeSeconds
	}
	if len(snap.Disks) > 0 {
		result.Disks = make([]DiskMetrics, 0, len(snap.Disks))
		for _, d := range snap.Disks {
			if strings.TrimSpace(d.Path) == "" || d.Total == 0 {
				continue
			}
			used := d.Used
			if used > d.Total {
				used = d.Total
			}
			pct := d.UsedPercent
			if pct <= 0 || pct > 100 || math.IsNaN(pct) || math.IsInf(pct, 0) {
				pct = max(0, min(100, 100*float64(used)/float64(d.Total)))
			}
			result.Disks = append(result.Disks, DiskMetrics{
				Path:        d.Path,
				Total:       d.Total,
				Used:        used,
				Free:        d.Free,
				UsedPercent: pct,
			})
		}
	}
	if len(snap.Networks) > 0 {
		result.Networks = make([]NetworkMetrics, 0, len(snap.Networks))
		for _, n := range snap.Networks {
			if strings.TrimSpace(n.Name) == "" || (n.BytesSent == 0 && n.BytesReceived == 0) {
				continue
			}
			result.Networks = append(result.Networks, NetworkMetrics{
				Name:          n.Name,
				BytesSent:     n.BytesSent,
				BytesReceived: n.BytesReceived,
			})
		}
	}
}

var (
	androidProcStatDenied atomic.Bool
	androidProcLoadDenied atomic.Bool
)

// readAndroidMetrics gathers device metrics safely on unrooted Android where SELinux restricts
// /proc/stat, /proc/loadavg, /proc/net/dev, and system mountpoints. It prioritizes sysinfo(2)
// and official telemetry exported by the Android Kotlin host so kernel auditd is never spammed.
func readAndroidMetrics(ctx context.Context) (rawSystemMetrics, error) {
	var result rawSystemMetrics
	result.CPUCores = runtime.NumCPU()

	// 1. Gather allowed kernel metrics via sysinfo(2) (load averages, swap, uptime, fallback RAM).
	fillAndroidSysinfo(&result)

	// 2. Overlay official telemetry from the Android Kotlin host (ActivityManager, StatFs, TrafficStats).
	if snap, ok := readAndroidTelemetryFile(androidrt.MetricsPath()); ok {
		applyAndroidTelemetry(&result, snap)
	}

	// 3. Best-effort /proc/meminfo for Cached/Buffers (allowed on Android) and fallback RAM/Swap.
	if memory, err := mem.VirtualMemoryWithContext(ctx); err == nil && memory.Total > 0 {
		if result.MemoryTotal == 0 {
			result.MemoryTotal, result.MemoryUsed, result.MemoryAvailable, result.MemoryPercent = memory.Total, memory.Used, memory.Available, memory.UsedPercent
		}
		if result.MemoryCached == 0 {
			result.MemoryCached = memory.Cached + memory.Buffers
		}
	}
	if result.SwapTotal == 0 {
		if swap, err := mem.SwapMemoryWithContext(ctx); err == nil {
			result.SwapTotal, result.SwapUsed, result.SwapPercent = swap.Total, swap.Used, swap.UsedPercent
		}
	}
	if result.UptimeSeconds == 0 {
		if uptime, err := host.UptimeWithContext(ctx); err == nil {
			result.UptimeSeconds = uptime
		}
	}

	// 4. Probe /proc/stat at most once if SELinux denies it so auditd is never spammed every tick.
	if !androidProcStatDenied.Load() {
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
		} else if times, err2 := cpu.TimesWithContext(ctx, false); err2 == nil && len(times) == 1 {
			result.cpuTotal, result.cpuIdle = times[0].Total(), times[0].Idle+times[0].Iowait
		} else {
			androidProcStatDenied.Store(true)
		}
	}

	if result.Load1 == 0 && result.Load5 == 0 && result.Load15 == 0 && !androidProcLoadDenied.Load() {
		if average, err := load.AvgWithContext(ctx); err == nil {
			result.Load1, result.Load5, result.Load15 = average.Load1, average.Load5, average.Load15
		} else {
			androidProcLoadDenied.Store(true)
		}
	}

	// 5. Fallback storage measurement on LGMON_HOME / /data if host telemetry did not provide disks.
	if len(result.Disks) == 0 {
		probe := strings.TrimSpace(os.Getenv("LGMON_HOME"))
		if probe == "" {
			probe = "/data"
		}
		if usage, err := disk.UsageWithContext(ctx, probe); err == nil && usage.Total > 0 {
			result.Disks = append(result.Disks, DiskMetrics{
				Path:        "/data",
				Total:       usage.Total,
				Used:        usage.Used,
				Free:        usage.Free,
				UsedPercent: usage.UsedPercent,
			})
		}
	}

	// 6. Fallback network counters if host telemetry did not provide TrafficStats.
	if len(result.Networks) == 0 {
		if networks, err := gnet.IOCountersWithContext(ctx, true); err == nil {
			for _, network := range networks {
				if network.BytesSent == 0 && network.BytesRecv == 0 {
					continue
				}
				result.Networks = append(result.Networks, NetworkMetrics{
					Name:          network.Name,
					BytesSent:     network.BytesSent,
					BytesReceived: network.BytesRecv,
				})
			}
		}
	}

	return result, nil
}
