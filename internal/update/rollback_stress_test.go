// Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor

package update

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestRollbackVersionAndFeedStress200Rounds(t *testing.T) {
	// 100 rounds of semver parsing, rollback boundary, and antisymmetry checks.
	for i := 0; i < 100; i++ {
		maj := i / 40
		min := (i * 7) % 100
		pat := (i * 13) % 100
		ver := fmt.Sprintf("%d.%d.%d", maj, min, pat)
		gotMaj, gotMin, gotPat, clean, ok := ParseStableVersion("v" + ver)
		if !ok || gotMaj != maj || gotMin != min || gotPat != pat || clean != ver {
			t.Fatalf("round %d: ParseStableVersion(%q) = (%d,%d,%d,%q,%v)", i, ver, gotMaj, gotMin, gotPat, clean, ok)
		}
		wantRollback := maj > 0 || (maj == 0 && min >= 45)
		if got := SupportsRollback(ver); got != wantRollback {
			t.Fatalf("round %d: SupportsRollback(%q) = %v, want %v", i, ver, got, wantRollback)
		}
		// Antisymmetry: if Newer(a, b) then !Newer(b, a).
		other := fmt.Sprintf("%d.%d.%d", maj, (min+1)%100, pat)
		if Newer(ver, other) && Newer(other, ver) {
			t.Fatalf("round %d: Newer antisymmetry violated for %q vs %q", i, ver, other)
		}
	}

	// 100 rounds of adversarial version rejection (path traversal, SSRF, leading zero, overflow, prerelease).
	badVersions := []string{
		"", "dev", "latest", "v0.45", "0.45.0-beta.1", "v0.45.0+build.1",
		"00.45.0", "0.045.0", "0.45.00", "1024.0.0", "0.1024.0", "0.0.1024",
		"-1.0.0", "0.-1.0", "../0.45.0", "0.45.0/../../etc/passwd", "0.45.0?foo=bar",
		"0.45.0#frag", "v0.45.0\r\nX-Inject: 1", "999999999999999999999.0.0",
	}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		t.Fatalf("unexpected HTTP request for invalid version: %s", r.URL.String())
	}))
	defer server.Close()

	for i := 0; i < 100; i++ {
		bad := badVersions[i%len(badVersions)]
		if i >= len(badVersions) {
			bad = fmt.Sprintf("v0.45.%d-rc%d", i, i%5)
		}
		if _, _, _, _, ok := ParseStableVersion(bad); ok {
			t.Fatalf("round %d: accepted invalid version %q", i, bad)
		}
		if SupportsRollback(bad) {
			t.Fatalf("round %d: SupportsRollback accepted invalid version %q", i, bad)
		}
		if _, err := ReleaseForVersion(context.Background(), server.Client(), server.URL+"/releases", bad, "windows", "amd64"); err == nil {
			t.Fatalf("round %d: ReleaseForVersion accepted invalid version %q", i, bad)
		} else if !strings.Contains(err.Error(), "无效的目标版本号") {
			t.Fatalf("round %d: unexpected error for %q: %v", i, bad, err)
		}
	}
}
