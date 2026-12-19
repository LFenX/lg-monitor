// Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor

package config

import (
	"strings"
	"testing"
)

func TestTargetConfigSkipsPausedTargetsAndKeepsWireCompatible(t *testing.T) {
	cfg := &Config{
		Targets: []Target{
			{ID: "active", Name: "Active", Match: Match{Process: "demo.exe"}},
			{ID: "paused-web", Name: "Paused Web", Match: Match{Process: "paused.exe"}, Paused: true},
			{ID: "paused-job", Name: "Paused Job", Collector: "c1", Job: &Job{Source: JobSource{Kind: "file", Path: `D:\logs\job.jsonl`}}, Paused: true},
		},
	}
	if err := Validate(cfg); err != nil {
		t.Fatalf("validate paused targets: %v", err)
	}
	versionPaused, dataPaused, err := TargetConfig(cfg, "c1", "host-a")
	if err != nil {
		t.Fatalf("TargetConfig(paused): %v", err)
	}
	if strings.Contains(string(dataPaused), "paused-web") || strings.Contains(string(dataPaused), "paused-job") || strings.Contains(string(dataPaused), `"paused"`) {
		t.Fatalf("collector payload leaked paused target or field: %s", dataPaused)
	}
	parsed, err := ParseTargetConfig(versionPaused, dataPaused)
	if err != nil {
		t.Fatalf("ParseTargetConfig(paused): %v", err)
	}
	if len(parsed.Targets) != 1 || parsed.Targets[0].ID != "active" {
		t.Fatalf("parsed targets = %+v", parsed.Targets)
	}

	// Resuming restores the target to the collector payload with a new version hash.
	cfg.Targets[1].Paused = false
	versionResumed, dataResumed, err := TargetConfig(cfg, "c1", "host-a")
	if err != nil {
		t.Fatalf("TargetConfig(resumed): %v", err)
	}
	if versionResumed == versionPaused {
		t.Fatal("resuming target did not change collector config version")
	}
	parsedResumed, err := ParseTargetConfig(versionResumed, dataResumed)
	if err != nil {
		t.Fatalf("ParseTargetConfig(resumed): %v", err)
	}
	if len(parsedResumed.Targets) != 2 || parsedResumed.Targets[1].ID != "paused-web" {
		t.Fatalf("resumed parsed targets = %+v", parsedResumed.Targets)
	}
}

func TestValidateAllowsPausedParentChildrenRulesAndBoards(t *testing.T) {
	cfg := &Config{
		Targets: []Target{
			{ID: "parent", Name: "Parent", Match: Match{Process: "parent.exe"}, Paused: true},
			{ID: "child", Name: "Child", Parent: "parent", Match: Match{Process: "child.exe"}, Paused: true},
		},
		Notifiers: []Notifier{
			{ID: "desktop", Type: "toast"},
		},
		Rules: []Rule{
			{ID: "parent-down", Type: "process_absent", Target: "parent", Severity: "critical", Notify: []string{"desktop"}},
			{ID: "child-down", Type: "process_absent", Target: "child", Severity: "warning", Notify: []string{"desktop"}},
		},
		Boards: []Board{
			{ID: "main", Name: "Main", Monitors: []string{"parent"}},
		},
	}
	if err := Validate(cfg); err != nil {
		t.Fatalf("valid paused config rejected: %v", err)
	}
}
