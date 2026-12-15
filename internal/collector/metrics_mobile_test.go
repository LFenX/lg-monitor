// Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor

package collector

import (
	"os"
	"path/filepath"
	"testing"
)

func TestAndroidTelemetryOverlay(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "android-metrics.json")
	payload := `{
		"cpuCores": 8,
		"cpuTotal": 200.0,
		"cpuIdle": 150.0,
		"memoryTotal": 8589934592,
		"memoryAvailable": 2147483648,
		"uptimeSeconds": 7200,
		"disks": [{"path": "/data", "total": 100000, "used": 25000, "free": 75000}],
		"networks": [{"name": "android", "bytesSent": 4096, "bytesReceived": 8192}]
	}`
	if err := os.WriteFile(path, []byte(payload), 0o600); err != nil {
		t.Fatal(err)
	}
	snap, ok := readAndroidTelemetryFile(path)
	if !ok {
		t.Fatal("expected telemetry file to parse")
	}
	var out rawSystemMetrics
	applyAndroidTelemetry(&out, snap)
	if out.CPUCores != 8 || out.cpuTotal != 200.0 || out.cpuIdle != 150.0 {
		t.Fatalf("unexpected CPU fields: %+v", out)
	}
	if out.MemoryTotal != 8589934592 || out.MemoryUsed != 6442450944 || out.MemoryPercent != 75 {
		t.Fatalf("unexpected memory fields: total=%d used=%d pct=%v", out.MemoryTotal, out.MemoryUsed, out.MemoryPercent)
	}
	if out.UptimeSeconds != 7200 {
		t.Fatalf("uptime=%d, want 7200", out.UptimeSeconds)
	}
	if len(out.Disks) != 1 || out.Disks[0].UsedPercent != 25 {
		t.Fatalf("unexpected disks: %+v", out.Disks)
	}
	if len(out.Networks) != 1 || out.Networks[0].BytesReceived != 8192 {
		t.Fatalf("unexpected networks: %+v", out.Networks)
	}
	if err := out.SystemMetrics.Validate(); err != nil {
		t.Fatalf("SystemMetrics.Validate failed: %v", err)
	}
}
