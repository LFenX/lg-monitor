// Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor

package update

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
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
