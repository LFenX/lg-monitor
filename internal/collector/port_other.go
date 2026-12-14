//go:build !windows

// Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor

package collector

import (
	"context"

	gnet "github.com/shirou/gopsutil/v4/net"
)

type nativeNoUIDConnections struct{}

func (nativeNoUIDConnections) Connections(ctx context.Context, kind string) ([]gnet.ConnectionStat, error) {
	// Skip reading /proc/<pid>/status per socket for UIDs that lgmon never uses.
	return gnet.ConnectionsWithoutUidsWithContext(ctx, kind)
}

func newNativePortBackend() any {
	return nativeNoUIDConnections{}
}
