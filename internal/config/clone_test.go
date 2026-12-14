// Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor

package config

import (
	"testing"
)

func TestConfigCloneIsolatesAllNestedCollectionsAndPointers(t *testing.T) {
	enabled := true
	notifyResolved := false
	critical := true
	receipt := false
	maxVal, warnVal, critVal := 100.0, 80.0, 95.0
	port := 8080

	orig := &Config{
		Settings: Settings{
			ProgramNames: []ProgramName{{Name: "API", Process: "node", Detail: "server.ts"}},
			CollectorMonitors: []CollectorMonitor{
				{ID: "backup", Enabled: &enabled},
			},
			LAN: LANSettings{
				WebBoards:       []string{"main"},
				Peers:           []string{"10.0.0.2"},
				WebServices:     map[string][]string{"main": {"web"}},
				WebDeviceBoards: map[string][]string{"dev-a": {"ops"}},
				WebDeviceServices: map[string]map[string][]string{
					"dev-a": {"ops": {"svc-1"}},
				},
			},
		},
		Boards: []Board{
			{ID: "main", Name: "Main", Monitors: []string{"web"}, Cards: map[string]string{"web": "pulse"}},
		},
		Targets: []Target{
			{
				ID:    "job-1",
				Match: Match{Port: &port},
				Job: &Job{
					Stages: []JobStage{{ID: "fetch", Critical: &critical, Receipt: &receipt}},
				},
			},
		},
		Notifiers: []Notifier{
			{
				ID:             "toast",
				Type:           "toast",
				Enabled:        &enabled,
				NotifyResolved: &notifyResolved,
				QuietHours:     &QuietHours{Start: "23:00", End: "07:00"},
			},
		},
		Dashboards: []Dashboard{
			{
				ID: "overview",
				Panels: []DashboardPanel{
					{ID: "cpu", Max: &maxVal, Warn: &warnVal, Critical: &critVal},
				},
			},
		},
	}

	cloned := orig.clone()

	// Mutate every nested slice, map, and pointer in cloned and ensure orig is completely untouched.
	cloned.Settings.ProgramNames[0].Name = "mutated"
	*cloned.Settings.CollectorMonitors[0].Enabled = false
	cloned.Settings.LAN.Peers[0] = "10.0.0.9"
	cloned.Settings.LAN.WebDeviceServices["dev-a"]["ops"][0] = "mutated"
	cloned.Settings.LAN.WebDeviceServices["dev-a"]["extra"] = []string{"x"}
	cloned.Boards[0].Monitors[0] = "mutated"
	cloned.Boards[0].Cards["web"] = "minimal"
	*cloned.Targets[0].Job.Stages[0].Critical = false
	*cloned.Targets[0].Job.Stages[0].Receipt = true
	*cloned.Notifiers[0].Enabled = false
	*cloned.Notifiers[0].NotifyResolved = true
	cloned.Notifiers[0].QuietHours.Start = "00:00"
	*cloned.Dashboards[0].Panels[0].Max = 50
	*cloned.Dashboards[0].Panels[0].Warn = 40
	*cloned.Dashboards[0].Panels[0].Critical = 45

	if orig.Settings.ProgramNames[0].Name != "API" {
		t.Fatalf("ProgramNames shared with clone")
	}
	if !*orig.Settings.CollectorMonitors[0].Enabled {
		t.Fatalf("CollectorMonitors.Enabled pointer shared with clone")
	}
	if orig.Settings.LAN.Peers[0] != "10.0.0.2" {
		t.Fatalf("LAN.Peers shared with clone")
	}
	if orig.Settings.LAN.WebDeviceServices["dev-a"]["ops"][0] != "svc-1" || len(orig.Settings.LAN.WebDeviceServices["dev-a"]) != 1 {
		t.Fatalf("LAN.WebDeviceServices shared with clone")
	}
	if orig.Boards[0].Monitors[0] != "web" || orig.Boards[0].Cards["web"] != "pulse" {
		t.Fatalf("Boards slice/map shared with clone")
	}
	if !*orig.Targets[0].Job.Stages[0].Critical || *orig.Targets[0].Job.Stages[0].Receipt {
		t.Fatalf("Job.Stages bool pointers shared with clone")
	}
	if !*orig.Notifiers[0].Enabled || *orig.Notifiers[0].NotifyResolved || orig.Notifiers[0].QuietHours.Start != "23:00" {
		t.Fatalf("Notifier pointers shared with clone")
	}
	if *orig.Dashboards[0].Panels[0].Max != 100 || *orig.Dashboards[0].Panels[0].Warn != 80 || *orig.Dashboards[0].Panels[0].Critical != 95 {
		t.Fatalf("DashboardPanel float pointers shared with clone")
	}
}
