// Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor

package update

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

type fakeReleases struct {
	installer []byte
	sum       string
	missing   bool
}

func (f *fakeReleases) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	base := "http://" + r.Host
	switch r.URL.Path {
	case "/releases/latest":
		if f.missing {
			http.NotFound(w, r)
			return
		}
		_ = json.NewEncoder(w).Encode(map[string]any{
			"tag_name": "v0.9.0", "body": "- 虚构更新内容", "html_url": base + "/page", "published_at": "2026-11-17T00:00:00Z",
			"assets": []map[string]any{
				{"name": "lgmon-0.9.0-windows-amd64-setup.exe", "browser_download_url": base + "/engine", "size": 9},
				{"name": "lgmon-setup-0.9.0.exe", "browser_download_url": base + "/setup", "size": len(f.installer)},
				{"name": "SHA256SUMS", "browser_download_url": base + "/sums", "size": 100},
			},
		})
	case "/sums":
		w.Write([]byte(strings.Repeat("0", 64) + "  lgmon-0.9.0-windows-amd64-setup.exe\n" + f.sum + "  lgmon-setup-0.9.0.exe\n"))
	case "/setup":
		w.Write(f.installer)
	default:
		http.NotFound(w, r)
	}
}

func TestLatestReleaseAndADownloadThatMustMatchItsChecksum(t *testing.T) {
	installer := []byte("FAKE_LGMON_SETUP_BYTES")
	digest := sha256.Sum256(installer)
	fake := &fakeReleases{installer: installer, sum: hex.EncodeToString(digest[:])}
	server := httptest.NewServer(fake)
	t.Cleanup(server.Close)
	release, err := Latest(context.Background(), server.Client(), server.URL+"/releases/latest")
	if err != nil || release.Version != "0.9.0" || release.File != "lgmon-setup-0.9.0.exe" || release.SHA256 != fake.sum || !strings.Contains(release.Notes, "虚构") {
		t.Fatalf("release=%+v err=%v", release, err)
	}
	dir := t.TempDir()
	var seen int64
	path, err := Download(context.Background(), server.Client(), release, dir, func(done, total int64) { seen = done })
	if err != nil || filepath.Base(path) != release.File || seen != int64(len(installer)) {
		t.Fatalf("path=%s seen=%d err=%v", path, seen, err)
	}
	if data, _ := os.ReadFile(path); string(data) != string(installer) {
		t.Fatal("downloaded bytes differ")
	}
	// A second download reuses the file that already matches.
	fake.installer = []byte("CHANGED")
	if again, err := Download(context.Background(), server.Client(), release, dir, nil); err != nil || again != path {
		t.Fatalf("reuse=%s err=%v", again, err)
	}
	// A file that does not match the published checksum is refused and removed.
	os.Remove(path)
	if _, err := Download(context.Background(), server.Client(), release, dir, nil); err == nil || !strings.Contains(err.Error(), "校验") {
		t.Fatalf("mismatch err=%v", err)
	}
	if entries, _ := os.ReadDir(dir); len(entries) != 0 {
		t.Fatalf("left behind %v", entries)
	}
	// No published release yet is not an error.
	fake.missing = true
	if none, err := Latest(context.Background(), server.Client(), server.URL+"/releases/latest"); err != nil || none.Version != "" {
		t.Fatalf("none=%+v err=%v", none, err)
	}
}

type releaseRoundTripper func(*http.Request) (*http.Response, error)

func (transport releaseRoundTripper) RoundTrip(request *http.Request) (*http.Response, error) {
	return transport(request)
}

func TestDefaultFeedUsesTheOfficialReleasePage(t *testing.T) {
	const tag = "v0.12.0"
	const file = "lgmon-setup-0.12.0.exe"
	const latestPage = "https://github.com/LFenX/lg-monitor/releases/latest"
	page := githubReleases + "/tag/" + tag
	assets := githubReleases + "/download/" + tag + "/"
	sum := strings.Repeat("1", 64)
	for _, tc := range []struct {
		name      string
		location  string
		checksum  string
		wantError string
		wantSums  bool
	}{
		{name: "stable release", location: page, checksum: sum, wantSums: true},
		{name: "relative link", location: "/LFenX/lg-monitor/releases/tag/" + tag, checksum: sum, wantSums: true},
		{name: "other repository", location: "https://github.com/someone/else/releases/tag/" + tag, wantError: "有效的正式版本"},
		{name: "prerelease", location: page + "-beta.1", wantError: "有效的正式版本"},
		{name: "missing installer checksum", location: page, checksum: "invalid", wantError: file, wantSums: true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			sawSums := false
			client := &http.Client{Transport: releaseRoundTripper(func(request *http.Request) (*http.Response, error) {
				recorder := httptest.NewRecorder()
				switch request.URL.String() {
				case latestPage:
					recorder.Header().Set("Location", tc.location)
					recorder.WriteHeader(http.StatusFound)
				case assets + "SHA256SUMS":
					sawSums = true
					recorder.WriteString(tc.checksum + "  " + file + "\n")
				default:
					t.Fatalf("unexpected request to %s", request.URL)
				}
				result := recorder.Result()
				result.Request = request
				return result, nil
			})}
			release, err := Latest(context.Background(), client, DefaultFeed)
			if sawSums != tc.wantSums {
				t.Fatalf("requested checksum: %v, want %v", sawSums, tc.wantSums)
			}
			if tc.wantError != "" {
				if err == nil || !strings.Contains(err.Error(), tc.wantError) || release != (Release{}) {
					t.Fatalf("release=%+v err=%v, want %q", release, err, tc.wantError)
				}
				return
			}
			if err != nil || release.Version != "0.12.0" || release.Page != page || release.File != file || release.URL != assets+file || release.SHA256 != sum {
				t.Fatalf("release=%+v err=%v", release, err)
			}
		})
	}
}

func TestADownloadWithoutProgressIsGivenUp(t *testing.T) {
	previous := stallTimeout
	stallTimeout = 100 * time.Millisecond
	defer func() { stallTimeout = previous }()
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte("F"))
		w.(http.Flusher).Flush()
		<-r.Context().Done()
	}))
	defer server.Close()
	dir := t.TempDir()
	release := Release{Version: "0.9.0", File: "lgmon-setup-0.9.0.exe", URL: server.URL, SHA256: strings.Repeat("0", 64)}
	if _, err := Download(context.Background(), server.Client(), release, dir, nil); !errors.Is(err, errStalled) {
		t.Fatalf("expected a stalled download, got %v", err)
	}
	if entries, _ := os.ReadDir(dir); len(entries) != 0 {
		t.Fatalf("left behind %v", entries)
	}
}

func TestPruneInstallersRemovesOldVersionsAndStalePartials(t *testing.T) {
	dir := t.TempDir()
	for name, size := range map[string]int{
		"lgmon-setup-0.20.0.exe":      128,
		"lgmon-setup-0.21.0.exe":      256,
		"lgmon-setup-0.22.0.exe":      512,
		"lgmon-setup-0.23.0.exe":      1024,
		"lgmon-setup-0.23.0.exe.part": 64,
		"keep-unrelated.txt":          32,
	} {
		if err := os.WriteFile(filepath.Join(dir, name), make([]byte, size), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	oldTime := time.Now().Add(-2 * time.Hour)
	_ = os.Chtimes(filepath.Join(dir, "lgmon-setup-0.23.0.exe.part"), oldTime, oldTime)

	removed, freed := PruneInstallers(dir, "", "0.22.0")
	if removed != 4 || freed != 128+256+512+64 {
		t.Fatalf("prune by currentVersion: removed=%d freed=%d", removed, freed)
	}
	if _, err := os.Stat(filepath.Join(dir, "lgmon-setup-0.23.0.exe")); err != nil {
		t.Fatalf("newer installer should be kept: %v", err)
	}
	if _, err := os.Stat(filepath.Join(dir, "keep-unrelated.txt")); err != nil {
		t.Fatalf("unrelated file should be kept: %v", err)
	}

	// Keeping a specific downloaded file removes even newer superseded ones.
	removed, freed = PruneInstallers(dir, "lgmon-setup-0.22.0.exe", "")
	if removed != 1 || freed != 1024 {
		t.Fatalf("prune by keepFile: removed=%d freed=%d", removed, freed)
	}
}

func TestLatestForPlatformAndroid(t *testing.T) {
	apkBytes := []byte("fake-apk-payload")
	sumBytes := sha256.Sum256(apkBytes)
	sum := hex.EncodeToString(sumBytes[:])
	var server *httptest.Server
	server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/latest.json":
			_, _ = w.Write([]byte(`{"tag_name":"v0.42.0","html_url":"https://github.com/LFenX/lg-monitor/releases/tag/v0.42.0","assets":[{"name":"lgmon-android-0.42.0.apk","browser_download_url":"` + server.URL + `/lgmon-android-0.42.0.apk","size":16},{"name":"SHA256SUMS","browser_download_url":"` + server.URL + `/SHA256SUMS"}]}`))
		case "/SHA256SUMS":
			_, _ = w.Write([]byte(sum + "  lgmon-android-0.42.0.apk\n"))
		default:
			http.NotFound(w, r)
		}
	}))
	defer server.Close()

	rel, err := LatestForPlatform(context.Background(), server.Client(), server.URL+"/latest.json", "android", "arm64")
	if err != nil {
		t.Fatalf("LatestForPlatform android failed: %v", err)
	}
	if rel.Version != "0.42.0" || rel.File != "lgmon-android-0.42.0.apk" || rel.SHA256 != sum || rel.Size != 16 {
		t.Fatalf("unexpected android release: %+v", rel)
	}
}

func TestLatestForPlatformAndroidMissingAssetReturnsVersion(t *testing.T) {
	var server *httptest.Server
	server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/latest.json":
			_, _ = w.Write([]byte(`{"tag_name":"v0.41.1","html_url":"https://github.com/LFenX/lg-monitor/releases/tag/v0.41.1","assets":[{"name":"lgmon-setup-0.41.1.exe","browser_download_url":"` + server.URL + `/lgmon-setup-0.41.1.exe","size":10},{"name":"SHA256SUMS","browser_download_url":"` + server.URL + `/SHA256SUMS"}]}`))
		case "/SHA256SUMS":
			_, _ = w.Write([]byte("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa  lgmon-setup-0.41.1.exe\n"))
		default:
			http.NotFound(w, r)
		}
	}))
	defer server.Close()

	rel, err := LatestForPlatform(context.Background(), server.Client(), server.URL+"/latest.json", "android", "arm64")
	var missing *AssetMissingError
	if !errors.Is(err, ErrAssetMissing) || !errors.As(err, &missing) {
		t.Fatalf("expected AssetMissingError, got err=%v", err)
	}
	if rel != (Release{}) {
		t.Fatalf("expected zero Release on error, got %+v", rel)
	}
	if missing.Version != "0.41.1" {
		t.Fatalf("expected parsed version 0.41.1 on AssetMissingError, got %+v", missing)
	}
}

func TestHistoryForPlatformAndReleaseForVersion(t *testing.T) {
	v44Bytes := []byte("SETUP_0_44_1")
	v45Bytes := []byte("SETUP_0_45_0")
	sum44 := sha256.Sum256(v44Bytes)
	sum45 := sha256.Sum256(v45Bytes)

	var server *httptest.Server
	server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/releases":
			_ = json.NewEncoder(w).Encode([]map[string]any{
				{
					"tag_name":     "v0.44.1",
					"body":         "Legacy release",
					"html_url":     server.URL + "/tag/v0.44.1",
					"published_at": "2026-12-10T00:00:00Z",
					"assets": []map[string]any{
						{"name": "lgmon-setup-0.44.1.exe", "browser_download_url": server.URL + "/dl/0.44.1", "size": len(v44Bytes)},
						{"name": "SHA256SUMS", "browser_download_url": server.URL + "/sums/0.44.1"},
					},
				},
				{
					"tag_name":     "v0.45.0-beta.1",
					"prerelease":   true,
					"html_url":     server.URL + "/tag/v0.45.0-beta.1",
					"published_at": "2026-12-15T00:00:00Z",
					"assets":       []map[string]any{},
				},
				{
					"tag_name":     "v0.45.0",
					"body":         "UIDIY + Rollback",
					"html_url":     server.URL + "/tag/v0.45.0",
					"published_at": "2026-12-20T00:00:00Z",
					"assets": []map[string]any{
						{"name": "lgmon-setup-0.45.0.exe", "browser_download_url": server.URL + "/dl/0.45.0", "size": len(v45Bytes)},
						{"name": "SHA256SUMS", "browser_download_url": server.URL + "/sums/0.45.0"},
					},
				},
				{
					"tag_name": "v0.46.0",
					"draft":    true,
					"assets":   []map[string]any{},
				},
			})
		case "/sums/0.44.1":
			_, _ = w.Write([]byte(hex.EncodeToString(sum44[:]) + "  lgmon-setup-0.44.1.exe\n"))
		case "/sums/0.45.0":
			_, _ = w.Write([]byte(hex.EncodeToString(sum45[:]) + "  lgmon-setup-0.45.0.exe\n"))
		default:
			http.NotFound(w, r)
		}
	}))
	defer server.Close()

	list, err := HistoryForPlatform(context.Background(), server.Client(), server.URL+"/releases", "windows", "amd64", 10)
	if err != nil {
		t.Fatalf("HistoryForPlatform: %v", err)
	}
	if len(list) != 2 || list[0].Version != "0.45.0" || list[1].Version != "0.44.1" {
		t.Fatalf("expected [0.45.0, 0.44.1], got %+v", list)
	}

	rel, err := ReleaseForVersion(context.Background(), server.Client(), server.URL+"/releases", "v0.44.1", "windows", "amd64")
	if err != nil {
		t.Fatalf("ReleaseForVersion: %v", err)
	}
	if rel.Version != "0.44.1" || rel.File != "lgmon-setup-0.44.1.exe" || rel.SHA256 != hex.EncodeToString(sum44[:]) {
		t.Fatalf("unexpected resolved release: %+v", rel)
	}

	if _, err := ReleaseForVersion(context.Background(), server.Client(), server.URL+"/releases", "../evil", "windows", "amd64"); err == nil {
		t.Fatal("expected invalid version error")
	}
	if _, err := ReleaseForVersion(context.Background(), server.Client(), server.URL+"/releases", "0.99.0", "windows", "amd64"); err == nil {
		t.Fatal("expected missing version error")
	}
}

func TestHistoryForPlatformFallsBackToAtomWhenAPIRateLimited(t *testing.T) {
	client := &http.Client{Transport: releaseRoundTripper(func(r *http.Request) (*http.Response, error) {
		rec := httptest.NewRecorder()
		switch r.URL.String() {
		case DefaultReleasesAPI:
			rec.WriteHeader(http.StatusForbidden)
			rec.WriteString(`{"message":"API rate limit exceeded"}`)
		case DefaultReleasesAtom:
			rec.WriteHeader(http.StatusOK)
			rec.WriteString(`<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <entry>
    <title>v0.44.1</title>
    <updated>2026-12-10T00:00:00Z</updated>
    <link rel="alternate" href="https://github.com/LFenX/lg-monitor/releases/tag/v0.44.1"/>
  </entry>
  <entry>
    <title>v0.45.0</title>
    <updated>2026-12-20T00:00:00Z</updated>
    <link rel="alternate" href="https://github.com/LFenX/lg-monitor/releases/tag/v0.45.0"/>
  </entry>
  <entry>
    <title>v0.45.0-beta.1</title>
    <updated>2026-12-19T00:00:00Z</updated>
    <link rel="alternate" href="https://github.com/LFenX/lg-monitor/releases/tag/v0.45.0-beta.1"/>
  </entry>
</feed>`)
		default:
			t.Fatalf("unexpected request: %s", r.URL)
		}
		res := rec.Result()
		res.Request = r
		return res, nil
	})}

	list, err := HistoryForPlatform(context.Background(), client, DefaultFeed, "windows", "amd64", 10)
	if err != nil {
		t.Fatalf("HistoryForPlatform Atom fallback: %v", err)
	}
	if len(list) != 2 || list[0].Version != "0.45.0" || list[1].Version != "0.44.1" {
		t.Fatalf("unexpected atom fallback list: %+v", list)
	}
	if list[1].File != "lgmon-setup-0.44.1.exe" || !strings.HasSuffix(list[1].URL, "/v0.44.1/lgmon-setup-0.44.1.exe") {
		t.Fatalf("unexpected atom release metadata: %+v", list[1])
	}
}

func TestSafeURLRedirectAndFilenameBarriers(t *testing.T) {
	if SafeURL("javascript:alert(1)", true) || SafeURL("file:///C:/Windows/calc.exe", true) || SafeURL("http://evil.example/a.exe", true) ||
		SafeURL("https://:443/empty-host", true) || SafeURL("https://user:pass@github.com/a.exe", false) ||
		SafeURL("https://169.254.169.254/latest/meta-data", true) || SafeURL("https://192.168.1.1/setup.exe", true) ||
		SafeURL("https://127.1/a.exe", false) || SafeURL("https://2130706433/a.exe", false) ||
		SafeURL("https://0x7f000001/a.exe", false) || SafeURL("https://0177.0.0.1/a.exe", false) ||
		SafeURL("https://2852039166/latest", false) || SafeURL("https://0xa9fea9fe/latest", false) ||
		SafeURL("https://0.1.2.3/a.exe", false) || SafeURL("https://intranet/a.exe", false) ||
		SafeURL("https://metadata.google.internal/a", false) || SafeURL(`https://github.com/foo\bar`, false) ||
		SafeURL("https://[64:ff9b::169.254.169.254]/a", false) || SafeURL("https://[64:ff9b::10.0.0.1]/a", false) ||
		SafeURL("https://[::127.0.0.1]/a", false) || SafeURL("https://[2002:a9fe:a9fe::1]/a", false) {
		t.Fatal("unsafe URLs unexpectedly allowed")
	}
	if !SafeURL("https://github.com/LFenX/lg-monitor/releases/tag/v0.45.0", false) || !SafeURL("http://127.0.0.1:8080/test", true) {
		t.Fatal("safe URLs unexpectedly rejected")
	}

	origReq, _ := http.NewRequest(http.MethodGet, "https://github.com/LFenX/lg-monitor/releases/latest", nil)
	downgradeReq, _ := http.NewRequest(http.MethodGet, "http://github.com/evil", nil)
	if err := SafeRedirectPolicy(downgradeReq, []*http.Request{origReq}); err == nil {
		t.Fatal("HTTPS->HTTP downgrade redirect was not blocked")
	}
	// Multi-hop http -> https -> http must also be rejected.
	httpOrig, _ := http.NewRequest(http.MethodGet, "http://127.0.0.1:8080/start", nil)
	if err := SafeRedirectPolicy(downgradeReq, []*http.Request{httpOrig, origReq}); err == nil {
		t.Fatal("http->https->http downgrade chain was not blocked")
	}
	// Loopback feed redirecting to non-loopback metadata IP must be blocked.
	metaReq, _ := http.NewRequest(http.MethodGet, "https://169.254.169.254/latest/meta-data", nil)
	if err := SafeRedirectPolicy(metaReq, []*http.Request{httpOrig}); err == nil {
		t.Fatal("loopback->metadata redirect was not blocked")
	}
	for _, target := range []string{
		"https://127.0.0.1:7444/api/v1/system/restart",
		"https://127.1:7444/api/v1/system/restart",
		"https://2130706433:7444/api/v1/system/restart",
		"https://0x7f000001:7444/api/v1/system/restart",
		"https://0177.0.0.1:7444/api/v1/system/restart",
		"https://0.1.2.3/foo",
		"https://intranet/foo",
		"https://metadata.google.internal/foo",
		"https://localhost.:7444/api/v1/system/restart",
		"https://sub.localhost:7444/api/v1/system/restart",
		"https://printer.local./foo",
		"https://[fe80::1%25eth0]/foo",
		"https://100.64.0.10:7444/api/v1/system/restart",
		"https://[fd7a:115c:a1e0::1]/foo",
	} {
		ssrfReq, _ := http.NewRequest(http.MethodGet, target, nil)
		if err := SafeRedirectPolicy(ssrfReq, []*http.Request{origReq}); err == nil {
			t.Fatalf("public->private/local SSRF redirect %q was not blocked", target)
		}
	}
	okReq, _ := http.NewRequest(http.MethodGet, "https://objects.githubusercontent.com/file.exe", nil)
	if err := SafeRedirectPolicy(okReq, []*http.Request{origReq}); err != nil {
		t.Fatalf("valid HTTPS redirect blocked: %v", err)
	}

	// Download must reject ".", "..", and path separators in release.File.
	for _, bad := range []string{"", ".", "..", "../evil.exe", `foo\bar.exe`, "C:evil.exe"} {
		_, err := Download(context.Background(), http.DefaultClient, Release{
			Version: "0.45.0",
			File:    bad,
			URL:     "https://github.com/LFenX/lg-monitor/releases/download/v0.45.0/a.exe",
			SHA256:  strings.Repeat("a", 64),
		}, t.TempDir(), nil)
		if err == nil {
			t.Fatalf("Download accepted bad filename %q", bad)
		}
	}
}

func TestPruneInstallersOlderThanProtectsFreshRollbackInstaller(t *testing.T) {
	dir := t.TempDir()
	now := time.Date(2026, 12, 20, 12, 0, 0, 0, time.UTC)

	freshRollback := filepath.Join(dir, "lgmon-setup-0.44.1.exe")
	staleRollback := filepath.Join(dir, "lgmon-setup-0.43.0.exe")
	newerUpgrade := filepath.Join(dir, "lgmon-setup-0.46.0.exe")
	for _, p := range []string{freshRollback, staleRollback, newerUpgrade} {
		if err := os.WriteFile(p, make([]byte, 256), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	_ = os.Chtimes(freshRollback, now.Add(-10*time.Minute), now.Add(-10*time.Minute))
	_ = os.Chtimes(staleRollback, now.Add(-2*time.Hour), now.Add(-2*time.Hour))
	_ = os.Chtimes(newerUpgrade, now.Add(-2*time.Hour), now.Add(-2*time.Hour))

	removed, freed := PruneInstallersOlderThan(dir, "0.45.0", now, DefaultStaleTempAge)
	if removed != 1 || freed != 256 {
		t.Fatalf("PruneInstallersOlderThan = (%d, %d), want (1, 256)", removed, freed)
	}
	if _, err := os.Stat(staleRollback); !os.IsNotExist(err) {
		t.Fatalf("stale rollback installer should have been pruned, err=%v", err)
	}
	for _, kept := range []string{freshRollback, newerUpgrade} {
		if _, err := os.Stat(kept); err != nil {
			t.Fatalf("expected %s kept, got %v", filepath.Base(kept), err)
		}
	}
}

func TestDownloadCacheHitRefreshesModTimeAndDoesNotPruneSiblings(t *testing.T) {
	dir := t.TempDir()
	payload := []byte("verified-rollback-installer")
	sumBytes := sha256.Sum256(payload)
	sum := hex.EncodeToString(sumBytes[:])

	target := filepath.Join(dir, "lgmon-setup-0.44.1.exe")
	sibling := filepath.Join(dir, "lgmon-setup-0.46.0.exe")
	if err := os.WriteFile(target, payload, 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(sibling, []byte("other-installer"), 0o600); err != nil {
		t.Fatal(err)
	}
	old := time.Now().Add(-3 * time.Hour)
	if err := os.Chtimes(target, old, old); err != nil {
		t.Fatal(err)
	}

	got, err := Download(context.Background(), http.DefaultClient, Release{
		Version: "0.44.1",
		File:    "lgmon-setup-0.44.1.exe",
		URL:     "https://github.com/LFenX/lg-monitor/releases/download/v0.44.1/lgmon-setup-0.44.1.exe",
		SHA256:  sum,
	}, dir, nil)
	if err != nil || got != target {
		t.Fatalf("Download cache hit failed: path=%q err=%v", got, err)
	}
	info, err := os.Stat(target)
	if err != nil {
		t.Fatal(err)
	}
	if time.Since(info.ModTime()) > time.Minute {
		t.Fatalf("expected cache-hit mtime refreshed, got %v", info.ModTime())
	}
	if _, err := os.Stat(sibling); err != nil {
		t.Fatalf("Download must not delete sibling installers unsynchronized: %v", err)
	}
}

func TestDownloadEnforcesMaxDownloadBytes(t *testing.T) {
	prev := maxDownloadBytes
	maxDownloadBytes = 1024
	defer func() { maxDownloadBytes = prev }()

	// Case 1: oversized Content-Length rejected up front with no temp file left behind.
	oversized := bytes.Repeat([]byte("A"), 2048)
	srv1 := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write(oversized)
	}))
	defer srv1.Close()
	dir1 := t.TempDir()
	_, err := Download(context.Background(), srv1.Client(), Release{
		Version: "0.45.0",
		File:    "lgmon-setup-0.45.0.exe",
		URL:     srv1.URL + "/setup.exe",
		SHA256:  strings.Repeat("b", 64),
	}, dir1, nil)
	if err == nil || !strings.Contains(err.Error(), "安全上限") {
		t.Fatalf("expected maxDownloadBytes error on Content-Length, got %v", err)
	}
	if entries, _ := os.ReadDir(dir1); len(entries) != 0 {
		t.Fatalf("expected empty dir after Content-Length rejection, got %v", entries)
	}

	// Case 2: chunked response without Content-Length exceeding cap aborts mid-stream and deletes .part file.
	srv2 := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		flusher, _ := w.(http.Flusher)
		for i := 0; i < 4; i++ {
			_, _ = w.Write(bytes.Repeat([]byte("B"), 512))
			if flusher != nil {
				flusher.Flush()
			}
		}
	}))
	defer srv2.Close()
	dir2 := t.TempDir()
	_, err = Download(context.Background(), srv2.Client(), Release{
		Version: "0.45.0",
		File:    "lgmon-setup-0.45.0.exe",
		URL:     srv2.URL + "/chunked.exe",
		SHA256:  strings.Repeat("c", 64),
	}, dir2, nil)
	if err == nil || !strings.Contains(err.Error(), "安全上限") {
		t.Fatalf("expected maxDownloadBytes error on chunked stream, got %v", err)
	}
	if entries, _ := os.ReadDir(dir2); len(entries) != 0 {
		t.Fatalf("expected partial cleaned up after chunked cap abort, got %v", entries)
	}
}

func TestProxyDialAddrDefaultPorts(t *testing.T) {
	cases := []struct {
		raw  string
		want string
	}{
		{"http://127.0.0.1", "127.0.0.1:80"},
		{"http://127.0.0.1:7890", "127.0.0.1:7890"},
		{"https://proxy.example.com", "proxy.example.com:443"},
		{"https://proxy.example.com:8443", "proxy.example.com:8443"},
		{"socks5://127.0.0.1", "127.0.0.1:1080"},
		{"socks5h://127.0.0.1", "127.0.0.1:1080"},
		{"socks5h://[::1]", "[::1]:1080"},
		{"socks5://127.0.0.1:7891", "127.0.0.1:7891"},
	}
	for _, tc := range cases {
		parsed, err := url.Parse(tc.raw)
		if err != nil {
			t.Fatalf("parse %q: %v", tc.raw, err)
		}
		if got := proxyDialAddr(parsed); got != tc.want {
			t.Fatalf("proxyDialAddr(%q) = %q, want %q", tc.raw, got, tc.want)
		}
	}
}

func TestParseWindowsProxyServer(t *testing.T) {
	cases := []struct {
		raw  string
		want string
	}{
		{"", ""},
		{"127.0.0.1:7890", "http://127.0.0.1:7890"},
		{"127.0.0.1:7890;", "http://127.0.0.1:7890"},
		{"https=127.0.0.1:7890;http=127.0.0.1:8080", "http://127.0.0.1:7890"},
		{"HTTPS=127.0.0.1:7890", "http://127.0.0.1:7890"},
		{"http=127.0.0.1:8080;HTTPS=https://proxy.example.com:8443", "https://proxy.example.com:8443"},
		{"socks=127.0.0.1:1080", "socks5://127.0.0.1:1080"},
		{"socks=127.0.0.1", "socks5://127.0.0.1"},
		{"http=127.0.0.1:7890;socks=127.0.0.1:7891", "socks5://127.0.0.1:7891"},
		{"http=127.0.0.1:7890", ""},
		{"ftp=127.0.0.1:21", ""},
		{"socks5://127.0.0.1:7891", "socks5://127.0.0.1:7891"},
		{"socks4://127.0.0.1:1080", ""},
	}
	for _, tc := range cases {
		got := ParseWindowsProxyServer(tc.raw)
		gotStr := ""
		if got != nil {
			gotStr = got.String()
		}
		if gotStr != tc.want {
			t.Fatalf("ParseWindowsProxyServer(%q) = %q, want %q", tc.raw, gotStr, tc.want)
		}
	}
}
