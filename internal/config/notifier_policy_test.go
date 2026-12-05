// Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor

package config

import (
	"testing"
	"testing/fstest"
	"time"
)

func TestQuietHoursActiveAndValidation(t *testing.T) {
	overnight := &QuietHours{Start: "23:00", End: "08:00"}
	at := func(h, m int) time.Time {
		return time.Date(2026, 12, 6, h, m, 0, 0, time.Local)
	}
	if !overnight.Active(at(23, 0)) || !overnight.Active(at(2, 30)) || !overnight.Active(at(7, 59)) {
		t.Fatal("expected overnight quiet hours to be active")
	}
	if overnight.Active(at(8, 0)) || overnight.Active(at(12, 0)) || overnight.Active(at(22, 59)) {
		t.Fatal("expected overnight quiet hours to be inactive")
	}
	day := &QuietHours{Start: "12:00", End: "14:00"}
	if !day.Active(at(12, 30)) || day.Active(at(14, 0)) || day.Active(at(11, 59)) {
		t.Fatal("same-day quiet hours mismatch")
	}
	files := fstest.MapFS{
		"notifiers.yaml": {Data: []byte("notifiers:\n- id: desktop\n  type: toast\n  enabled: false\n  notifyResolved: false\n  sound: silent\n  batchWindow: 10s\n  soundCooldown: 2m\n  quietHours:\n    start: '23:00'\n    end: '07:30'\n    allowCritical: true\n    mode: silent\n")},
	}
	cfg, err := Load(files)
	if err != nil {
		t.Fatalf("valid toast policy rejected: %v", err)
	}
	n := cfg.Notifiers[0]
	if n.IsEnabled() || n.ShouldNotifyResolved() || n.EffectiveSound() != "silent" || n.EffectiveBatchWindow() != 10*time.Second || n.EffectiveSoundCooldown() != 2*time.Minute {
		t.Fatalf("unexpected defaults: %+v", n)
	}
	bad := []string{
		"notifiers: [{id: hook, type: webhook, urlRef: ref, sound: silent}]\n",
		"notifiers: [{id: desktop, type: toast, sound: loud}]\n",
		"notifiers: [{id: desktop, type: toast, batchWindow: 10m}]\n",
		"notifiers: [{id: desktop, type: toast, soundCooldown: 2h}]\n",
		"notifiers: [{id: desktop, type: toast, quietHours: {start: '22:00', end: '22:00'}}]\n",
		"notifiers: [{id: desktop, type: toast, quietHours: {start: '25:00', end: '08:00'}}]\n",
	}
	for _, raw := range bad {
		if _, err := Load(fstest.MapFS{"notifiers.yaml": {Data: []byte(raw)}}); err == nil {
			t.Fatalf("expected invalid notifier config to fail: %s", raw)
		}
	}
}
