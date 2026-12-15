//go:build !windows

// Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor

package collector

import (
	"context"
	"errors"
	"os"
	"runtime"

	"github.com/LFenX/lg-monitor/internal/androidrt"
	gprocess "github.com/shirou/gopsutil/v4/process"
)

func (nativeProcesses) LogicalProcessors() uint32 { return uint32(runtime.NumCPU()) }

func (nativeProcesses) Processes(ctx context.Context) ([]processEntry, error) {
	processes, err := gprocess.ProcessesWithContext(ctx)
	if err != nil {
		if androidrt.IsAndroid() && errors.Is(err, os.ErrPermission) {
			return nil, nil
		}
		return nil, err
	}
	entries := make([]processEntry, 0, len(processes))
	for _, process := range processes {
		entries = append(entries, processEntry{pid: process.Pid, reader: process})
	}
	return entries, nil
}
