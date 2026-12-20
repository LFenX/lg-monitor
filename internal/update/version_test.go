// Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor

package update

import "testing"

func TestNewerComparesReleaseNumbers(t *testing.T) {
	for _, item := range []struct {
		a, b string
		want bool
	}{
		{"0.9.0", "0.8.3", true},
		{"v1.0.0", "0.99.0", true},
		{"0.10.0", "0.9.0", true},
		{"0.9.0", "0.9.0", false},
		{"0.9", "0.9.0", false},
		{"0.9.1", "0.9", true},
		{"0.8.3", "0.9.0", false},
		{"1.0.0-rc1", "0.9.0", true},
		{"dev", "0.9.0", false},
		{"0.9.0", "dev", false},
		{"", "0.1.0", false},
	} {
		if got := Newer(item.a, item.b); got != item.want {
			t.Errorf("Newer(%q, %q) = %v", item.a, item.b, got)
		}
	}
}

func TestParseStableVersionAndSupportsRollback(t *testing.T) {
	for _, tc := range []struct {
		raw       string
		wantClean string
		wantOK    bool
		wantRoll  bool
	}{
		{"0.45.0", "0.45.0", true, true},
		{"v0.45.0", "0.45.0", true, true},
		{"0.45.1", "0.45.1", true, true},
		{"1.0.0", "1.0.0", true, true},
		{"0.44.1", "0.44.1", true, false},
		{"v0.44.99", "0.44.99", true, false},
		{"0.1.0", "0.1.0", true, false},
		{"dev", "", false, false},
		{"v0.45.0-rc1", "", false, false},
		{"0.45", "", false, false},
		{"00.45.0", "", false, false},
		{"2000.0.0", "", false, false},
		{"", "", false, false},
	} {
		_, _, _, clean, ok := ParseStableVersion(tc.raw)
		if ok != tc.wantOK || clean != tc.wantClean {
			t.Errorf("ParseStableVersion(%q) = (%q, %v), want (%q, %v)", tc.raw, clean, ok, tc.wantClean, tc.wantOK)
		}
		if got := SupportsRollback(tc.raw); got != tc.wantRoll {
			t.Errorf("SupportsRollback(%q) = %v, want %v", tc.raw, got, tc.wantRoll)
		}
	}
}
