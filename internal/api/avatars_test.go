// Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor

package api

import (
	"bytes"
	"container/list"
	"context"
	"encoding/base64"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

func TestAvatarRegistryServesImmutableBinaryAnd304(t *testing.T) {
	s := serverFixture(t, nil)
	pngBytes := append([]byte("\x89PNG\r\n\x1a\n"), []byte("avatar-fixture-bytes")...)
	dataURL := "data:image/png;base64," + base64.StdEncoding.EncodeToString(pngBytes)

	avatarURL, ok := RegisterAvatar(dataURL)
	if !ok || !strings.HasPrefix(avatarURL, "/api/v1/avatars/") {
		t.Fatalf("RegisterAvatar failed: %q %t", avatarURL, ok)
	}
	if _, bad := RegisterAvatar("fiora-0"); bad {
		t.Fatal("preset avatar should not register as binary blob")
	}

	r := httptest.NewRequest("GET", "http://127.0.0.1:7444"+avatarURL, nil)
	r.RemoteAddr = "127.0.0.1:1234"
	w := httptest.NewRecorder()
	s.ServeHTTP(w, r)
	if w.Code != 200 || w.Header().Get("Content-Type") != "image/png" || w.Header().Get("Cache-Control") != "private, max-age=31536000, immutable" || !bytes.Equal(w.Body.Bytes(), pngBytes) {
		t.Fatalf("avatar GET mismatch: code=%d ct=%q cc=%q len=%d", w.Code, w.Header().Get("Content-Type"), w.Header().Get("Cache-Control"), w.Body.Len())
	}
	etag := w.Header().Get("ETag")
	if etag == "" {
		t.Fatal("missing avatar ETag")
	}

	reval := httptest.NewRequest("GET", "http://127.0.0.1:7444"+avatarURL, nil)
	reval.RemoteAddr = "127.0.0.1:1234"
	reval.Header.Set("If-None-Match", etag)
	w304 := httptest.NewRecorder()
	s.ServeHTTP(w304, reval)
	if w304.Code != http.StatusNotModified || w304.Body.Len() != 0 {
		t.Fatalf("avatar 304 failed: code=%d len=%d", w304.Code, w304.Body.Len())
	}

	// Unknown or malformed hash returns 404.
	miss := httptest.NewRequest("GET", "http://127.0.0.1:7444/api/v1/avatars/not-a-hash", nil)
	miss.RemoteAddr = "127.0.0.1:1234"
	wMiss := httptest.NewRecorder()
	s.ServeHTTP(wMiss, miss)
	if wMiss.Code != 404 {
		t.Fatalf("bad hash got %d, want 404", wMiss.Code)
	}

	// Forbidden host is rejected.
	badHost := httptest.NewRequest("GET", "http://evil.invalid:7444"+avatarURL, nil)
	wBad := httptest.NewRecorder()
	s.ServeHTTP(wBad, badHost)
	if wBad.Code != 403 {
		t.Fatalf("forbidden host got %d, want 403", wBad.Code)
	}
}

func TestAvatarRegistryLRUPromotesActiveAvatars(t *testing.T) {
	reg := &avatarRegistry{items: map[string]*list.Element{}}
	hexHash := func(i int) string {
		const digits = "0123456789abcdef"
		var b [32]byte
		for p := range b {
			b[p] = '0'
		}
		v := i
		for p := 31; p >= 0 && v > 0; p-- {
			b[p] = digits[v%16]
			v /= 16
		}
		return string(b[:])
	}

	localHash := hexHash(1)
	staleHash := hexHash(2)
	reg.put(localHash, avatarBlob{contentType: "image/png", data: []byte("local")})
	reg.put(staleHash, avatarBlob{contentType: "image/png", data: []byte("stale")})

	for i := 3; i <= avatarRegistryMax; i++ {
		reg.put(hexHash(i), avatarBlob{contentType: "image/png", data: []byte("remote")})
	}
	// Re-registering (as /lan does) and looking up localHash promotes it to MRU.
	reg.put(localHash, avatarBlob{contentType: "image/png", data: []byte("local")})
	if _, ok := reg.get(localHash); !ok {
		t.Fatal("local avatar missing before overflow")
	}

	// Push 16 new avatars beyond capacity: staleHash (LRU) must be evicted, localHash must survive.
	for i := avatarRegistryMax + 1; i <= avatarRegistryMax+16; i++ {
		reg.put(hexHash(i), avatarBlob{contentType: "image/png", data: []byte("overflow")})
	}
	if _, ok := reg.get(localHash); !ok {
		t.Fatal("active local avatar was evicted despite LRU promotion")
	}
	if _, ok := reg.get(staleHash); ok {
		t.Fatal("stale untouched avatar should have been evicted")
	}
}

func TestLatestDownloadCacheSingleflightAndParallelGitHubStatsFetch(t *testing.T) {
	var releaseHits atomic.Int32
	gate := make(chan struct{})
	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/latest":
			releaseHits.Add(1)
			<-gate
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"html_url":"https://github.com/LFenX/lg-monitor/releases/tag/v1.0.0","assets":[{"name":"lgmon-setup-1.0.0.exe","browser_download_url":"https://github.com/LFenX/lg-monitor/releases/download/v1.0.0/lgmon-setup-1.0.0.exe"}]}`))
		case "/repo":
			time.Sleep(40 * time.Millisecond)
			_, _ = w.Write([]byte(`{"stargazers_count":42,"forks_count":7}`))
		case "/releases":
			time.Sleep(40 * time.Millisecond)
			_, _ = w.Write([]byte(`[{"tag_name":"v1.0.0","html_url":"https://github.com/LFenX/lg-monitor/releases/tag/v1.0.0","assets":[{"name":"lgmon-setup-1.0.0.exe","browser_download_url":"https://github.com/LFenX/lg-monitor/releases/download/v1.0.0/lgmon-setup-1.0.0.exe","download_count":10}]}]`))
		}
	}))
	defer ts.Close()

	cache := &latestDownloadCache{now: time.Now, client: ts.Client(), apiURL: ts.URL + "/latest"}
	var wg sync.WaitGroup
	results := make([]string, 6)
	for i := range results {
		wg.Add(1)
		go func() {
			defer wg.Done()
			results[i] = cache.resolve(context.Background())
		}()
	}
	time.Sleep(20 * time.Millisecond)
	close(gate)
	wg.Wait()
	if got := releaseHits.Load(); got != 1 {
		t.Fatalf("latestDownloadCache made %d concurrent upstream calls, want 1", got)
	}
	for i, u := range results {
		if !strings.HasSuffix(u, "lgmon-setup-1.0.0.exe") {
			t.Fatalf("result[%d] = %q", i, u)
		}
	}

	stats := &githubStatsCache{
		now:         time.Now,
		client:      ts.Client(),
		repoURL:     ts.URL + "/repo",
		releasesURL: ts.URL + "/releases",
	}
	got, _, ok := stats.fetch(context.Background(), time.Now())
	if !ok || got.Stars != 42 || got.Forks != 7 || got.Downloads != 10 {
		t.Fatalf("parallel githubStatsCache.fetch = %+v ok=%t", got, ok)
	}
}
