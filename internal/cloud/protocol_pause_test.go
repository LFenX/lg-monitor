// Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor

package cloud

import (
	"testing"

	"github.com/LFenX/lg-monitor/internal/api"
)

func TestCloudSnapshotRoundTripsPausedMonitorsAndBoardSummary(t *testing.T) {
	up100 := 100.0
	down50 := 50.0
	boards := []api.BoardInfo{
		{ID: "mixed", Name: "Mixed", Monitors: []string{"web", "paused-svc"}},
		{ID: "all-paused", Name: "Paused Only", Monitors: []string{"paused-svc"}},
	}
	monitors := []api.Monitor{
		{ID: "web", Name: "Web", State: "up", Overall: "up", Uptime: &up100, Beats: make([]string, beatCount)},
		{ID: "paused-svc", Name: "Paused Svc", State: "paused", Overall: "paused", Paused: true, Issue: "ignored", Uptime: &down50, Beats: make([]string, beatCount)},
	}

	meta, metaHash, state, stateHash := BuildCompactSnapshot(boards, monitors, nil, 1700000000000)
	if StateCode("paused") != 3 || DecodeStateCode(3) != "paused" {
		t.Fatalf("paused state code mismatch: %d / %s", StateCode("paused"), DecodeStateCode(3))
	}
	if state.Monitors["paused-svc"].State != 3 || state.Monitors["paused-svc"].Issue != "" {
		t.Fatalf("compact paused monitor state = %+v", state.Monitors["paused-svc"])
	}

	reconstructed := ReconstructDevice(RemoteDevicePayload{
		ID:        "dev-1",
		Name:      "Workstation",
		Online:    true,
		MetaHash:  metaHash,
		StateHash: stateHash,
		Meta:      &meta,
		State:     &state,
	})
	if reconstructed.Summary.DownCount != 0 || reconstructed.Summary.TotalCount != 2 {
		t.Fatalf("summary counts = %+v", reconstructed.Summary)
	}
	pm := reconstructed.Monitors["paused-svc"]
	if !pm.Paused || pm.State != "paused" || pm.Overall != "paused" {
		t.Fatalf("reconstructed paused monitor = %+v", pm)
	}
	mixedSummary := reconstructed.Boards["mixed"].Summary
	if mixedSummary.State != "up" || mixedSummary.Up != 1 || mixedSummary.Paused != 1 || mixedSummary.Down != 0 || mixedSummary.Unknown != 0 || mixedSummary.Uptime == nil || *mixedSummary.Uptime != 100 {
		t.Fatalf("mixed board summary = %+v", mixedSummary)
	}
	pausedOnlySummary := reconstructed.Boards["all-paused"].Summary
	if pausedOnlySummary.State != "paused" || pausedOnlySummary.Paused != 1 || pausedOnlySummary.Uptime != nil {
		t.Fatalf("all-paused board summary = %+v", pausedOnlySummary)
	}

	// Flipping paused -> up must immediately change CriticalStateHash for instant cloud push.
	beforeHash := CriticalStateHash(state)
	monitors[1].Paused = false
	monitors[1].State = "up"
	monitors[1].Overall = "up"
	_, _, resumedState, _ := BuildCompactSnapshot(boards, monitors, nil, 1700000001000)
	if CriticalStateHash(resumedState) == beforeHash {
		t.Fatal("CriticalStateHash did not change when monitor resumed from paused")
	}
}
