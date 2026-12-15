//go:build linux

// Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor

package collector

import "syscall"

func fillAndroidSysinfo(result *rawSystemMetrics) {
	var info syscall.Sysinfo_t
	if err := syscall.Sysinfo(&info); err != nil {
		return
	}
	unit := uint64(info.Unit)
	if unit == 0 {
		unit = 1
	}
	if result.UptimeSeconds == 0 && info.Uptime > 0 {
		result.UptimeSeconds = uint64(info.Uptime)
	}
	if result.MemoryTotal == 0 && info.Totalram > 0 {
		total := uint64(info.Totalram) * unit
		free := uint64(info.Freeram) * unit
		buff := uint64(info.Bufferram) * unit
		avail := free + buff
		if avail > total {
			avail = total
		}
		used := total - avail
		result.MemoryTotal = total
		result.MemoryAvailable = avail
		result.MemoryUsed = used
		result.MemoryCached = buff
		result.MemoryPercent = max(0, min(100, 100*float64(used)/float64(total)))
	}
	if result.SwapTotal == 0 && info.Totalswap > 0 {
		total := uint64(info.Totalswap) * unit
		free := uint64(info.Freeswap) * unit
		if free > total {
			free = total
		}
		used := total - free
		result.SwapTotal = total
		result.SwapUsed = used
		result.SwapPercent = max(0, min(100, 100*float64(used)/float64(total)))
	}
	if result.Load1 == 0 && result.Load5 == 0 && result.Load15 == 0 {
		const loadScale = 65536.0
		result.Load1 = float64(info.Loads[0]) / loadScale
		result.Load5 = float64(info.Loads[1]) / loadScale
		result.Load15 = float64(info.Loads[2]) / loadScale
	}
}
