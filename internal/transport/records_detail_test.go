// Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor

package transport

import (
	"testing"

	"github.com/LFenX/lg-monitor/internal/collector"
	"github.com/LFenX/lg-monitor/internal/pipeline"
	lgmonv1 "github.com/LFenX/lg-monitor/proto/lgmon/v1"
	"google.golang.org/protobuf/proto"
)

func TestProcessUsageDetailSurvivesProtobufAndClone(t *testing.T) {
	orig := pipeline.Message{
		CollectorID: "col-1",
		Seq:         7,
		TS:          1_700_000_000_000,
		Kind:        pipeline.KindSystemMetrics,
		SystemMetrics: &collector.SystemMetrics{
			TS:          1_700_000_000_000,
			CPUPercent:  25.5,
			CPUCores:    4,
			CorePercent: []float64{10, 20, 30, 40},
			Top: []collector.ProcessUsage{
				{Name: "node", Detail: "sync-worker.ts", Count: 2, PID: 1234, CPUPercent: 12.5, RSS: 64 << 20},
			},
			Containers: []collector.ContainerUsage{
				{ID: "abc", Name: "api", CPUPercent: 5, MemoryUsed: 128 << 20, MemoryLimit: 512 << 20, MemoryPercent: 25, PIDs: 8},
			},
		},
	}

	cloned := orig.Clone()
	cloned.SystemMetrics.CorePercent[0] = 99
	cloned.SystemMetrics.Top[0].Detail = "mutated.ts"
	cloned.SystemMetrics.Containers[0].Name = "mutated"
	if orig.SystemMetrics.CorePercent[0] != 10 || orig.SystemMetrics.Top[0].Detail != "sync-worker.ts" || orig.SystemMetrics.Containers[0].Name != "api" {
		t.Fatalf("pipeline.Message.Clone shared slice with original: %+v", orig.SystemMetrics)
	}

	rec, err := Encode(orig)
	if err != nil {
		t.Fatalf("Encode: %v", err)
	}
	wire, err := proto.Marshal(rec)
	if err != nil {
		t.Fatalf("proto.Marshal: %v", err)
	}
	var decodedRec lgmonv1.Record
	if err := proto.Unmarshal(wire, &decodedRec); err != nil {
		t.Fatalf("proto.Unmarshal: %v", err)
	}
	got, err := Decode("col-1", &decodedRec)
	if err != nil {
		t.Fatalf("Decode: %v", err)
	}
	if len(got.SystemMetrics.Top) != 1 || got.SystemMetrics.Top[0].Detail != "sync-worker.ts" {
		t.Fatalf("ProcessUsage.Detail lost in protobuf round-trip: %+v", got.SystemMetrics.Top)
	}
}
