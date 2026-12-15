//go:build !windows

// Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor

package collector

import (
	"context"
	"errors"
	"os"

	"github.com/LFenX/lg-monitor/internal/androidrt"
	gnet "github.com/shirou/gopsutil/v4/net"
)

type nativeNoUIDConnections struct{}

func (nativeNoUIDConnections) Connections(ctx context.Context, kind string) ([]gnet.ConnectionStat, error) {
	// Android 10+ SELinux denies /proc/net/tcp* reads for untrusted_app; skip them cleanly to avoid
	// triggering kernel auditd denials on every collection tick.
	if androidrt.IsAndroid() {
		return nil, nil
	}
	// Skip reading /proc/<pid>/status per socket for UIDs that lgmon never uses.
	conns, err := gnet.ConnectionsWithoutUidsWithContext(ctx, kind)
	if err != nil && errors.Is(err, os.ErrPermission) {
		return nil, nil
	}
	return conns, err
}

func newNativePortBackend() any {
	return nativeNoUIDConnections{}
}
