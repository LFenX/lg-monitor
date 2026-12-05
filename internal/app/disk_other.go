//go:build !windows

// Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor

package app

import (
	"os"
	"path/filepath"

	"github.com/LFenX/lg-monitor/internal/api"
	"github.com/shirou/gopsutil/v4/disk"
)

func diskUsageForPath(target string) (api.DiskVolume, error) {
	probe := filepath.Clean(target)
	for {
		if _, err := os.Stat(probe); err == nil {
			break
		}
		parent := filepath.Dir(probe)
		if parent == probe {
			break
		}
		probe = parent
	}
	usage, err := disk.Usage(probe)
	if err != nil {
		return api.DiskVolume{Root: "/"}, err
	}
	return api.DiskVolume{
		Root:       usage.Path,
		TotalBytes: usage.Total,
		FreeBytes:  usage.Free,
	}, nil
}

func listLocalDrives(string) []api.DiskVolume {
	parts, err := disk.Partitions(false)
	if err != nil {
		return []api.DiskVolume{}
	}
	seen := make(map[string]bool)
	out := make([]api.DiskVolume, 0, len(parts))
	for _, p := range parts {
		if p.Mountpoint == "" || seen[p.Mountpoint] {
			continue
		}
		seen[p.Mountpoint] = true
		u, uErr := disk.Usage(p.Mountpoint)
		if uErr != nil || u.Total == 0 {
			continue
		}
		out = append(out, api.DiskVolume{
			Root:       p.Mountpoint,
			TotalBytes: u.Total,
			FreeBytes:  u.Free,
		})
	}
	return out
}
