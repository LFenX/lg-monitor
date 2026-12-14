//go:build !windows

// Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor

package collector

import (
	"context"
	"fmt"

	gprocess "github.com/shirou/gopsutil/v4/process"
)

func (nativeWorkingDirectoryReader) ReadDirectory(ctx context.Context, identity ProcessIdentity) (string, error) {
	if err := ctx.Err(); err != nil {
		return "", err
	}
	proc := &gprocess.Process{Pid: identity.PID}
	created, err := proc.CreateTimeWithContext(ctx)
	if err != nil {
		return "", err
	}
	if identity.CreatedAt > 0 && created != identity.CreatedAt {
		return "", fmt.Errorf("进程身份已变化")
	}
	return proc.CwdWithContext(ctx)
}
