// Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor

package web

import (
	"compress/gzip"
	"errors"
	"io"
	"io/fs"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"testing/fstest"
)

func testHandler() *handler {
	return &handler{files: fstest.MapFS{
		"index.html":     {Data: []byte(`<html><body><!--LGMON_BOOTSTRAP--></body></html>`)},
		"assets/fake.js": {Data: []byte("console.log('fixture')")},
		"package.json":   {Data: []byte("PRIVATE_SOURCE")},
	}}
}

func TestIndexSessionIsUncachedJSONAndCannotEscapeScript(t *testing.T) {
	h := testHandler()
	h.session = func(r *http.Request) (string, bool, error) {
		return `fake</script><script>alert(1)</script>`, r.RemoteAddr == "127.0.0.1:1234", nil
	}
	for _, peer := range []string{"127.0.0.1:1234", "192.0.2.1:1234"} {
		r := httptest.NewRequest("GET", "http://127.0.0.1/", nil)
		r.RemoteAddr = peer
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		if w.Code != 200 || w.Header().Get("Cache-Control") != "no-store" || !strings.Contains(w.Header().Get("Content-Security-Policy"), "script-src 'self'") || strings.Contains(w.Body.String(), "<script>alert") {
			t.Fatalf("unsafe index: %d %s", w.Code, w.Body.String())
		}
		if (peer == "127.0.0.1:1234") != strings.Contains(w.Body.String(), `"scope":"read"`) || peer != "127.0.0.1:1234" && strings.Contains(w.Body.String(), "fake") {
			t.Fatal("local session leaked to a remote visitor")
		}
	}
}

func TestAssetsNeverExposeSourcesDirectoriesOrUnsupportedMethods(t *testing.T) {
	h := testHandler()
	for _, tc := range []struct {
		method, path string
		code         int
	}{{"GET", "/assets/fake.js", 200}, {"HEAD", "/", 200}, {"GET", "/assets/", 404}, {"GET", "/package.json", 404}, {"GET", "/assets/../package.json", 404}, {"POST", "/", 405}, {"GET", "/missing", 404}} {
		w := httptest.NewRecorder()
		h.ServeHTTP(w, httptest.NewRequest(tc.method, "http://127.0.0.1"+tc.path, nil))
		if w.Code != tc.code || strings.Contains(w.Body.String(), "PRIVATE_SOURCE") || tc.method == "HEAD" && w.Body.Len() != 0 {
			t.Fatalf("%s %s: %d %s", tc.method, tc.path, w.Code, w.Body.String())
		}
	}
	h.err = errors.New("网页尚未构建")
	w := httptest.NewRecorder()
	h.ServeHTTP(w, httptest.NewRequest("GET", "http://127.0.0.1/", nil))
	if w.Code != 503 || !strings.Contains(w.Body.String(), "尚未构建") {
		t.Fatal("missing build was disguised as an available page")
	}
}

func TestStaticAssetsServeCachedGzipWhenAccepted(t *testing.T) {
	payload := strings.Repeat("export const monitor = 'lgmon';\n", 120)
	h := &handler{files: fstest.MapFS{
		"assets/app.js": {Data: []byte(payload)},
	}}
	// Without Accept-Encoding, response stays uncompressed.
	plain := httptest.NewRecorder()
	h.ServeHTTP(plain, httptest.NewRequest("GET", "http://127.0.0.1/assets/app.js", nil))
	if plain.Code != 200 || plain.Header().Get("Content-Encoding") != "" || plain.Body.String() != payload {
		t.Fatalf("plain=%d enc=%q len=%d", plain.Code, plain.Header().Get("Content-Encoding"), plain.Body.Len())
	}
	// With Accept-Encoding: gzip, response is compressed and round-trips identically.
	req := httptest.NewRequest("GET", "http://127.0.0.1/assets/app.js", nil)
	req.Header.Set("Accept-Encoding", "gzip, deflate")
	gzRec := httptest.NewRecorder()
	h.ServeHTTP(gzRec, req)
	if gzRec.Code != 200 || gzRec.Header().Get("Content-Encoding") != "gzip" || gzRec.Body.Len() >= len(payload) {
		t.Fatalf("gzip=%d enc=%q len=%d raw=%d", gzRec.Code, gzRec.Header().Get("Content-Encoding"), gzRec.Body.Len(), len(payload))
	}
	reader, err := gzip.NewReader(gzRec.Body)
	if err != nil {
		t.Fatal(err)
	}
	decoded, err := io.ReadAll(reader)
	reader.Close()
	if err != nil || string(decoded) != payload {
		t.Fatalf("roundtrip mismatch: err=%v len=%d", err, len(decoded))
	}
}

func TestPrecompressedAssetsServeDirectlyOrDecompressAndHideGzPath(t *testing.T) {
	payload := strings.Repeat("export const board = 'lgmon';\n", 100)
	var buf strings.Builder
	gw := gzip.NewWriter(&buf)
	_, _ = gw.Write([]byte(payload))
	_ = gw.Close()
	h := &handler{files: fstest.MapFS{
		"assets/pre.js.gz": {Data: []byte(buf.String())},
	}}
	// Direct .gz path must stay hidden.
	direct := httptest.NewRecorder()
	h.ServeHTTP(direct, httptest.NewRequest("GET", "http://127.0.0.1/assets/pre.js.gz", nil))
	if direct.Code != 404 {
		t.Fatalf("direct .gz exposed: %d", direct.Code)
	}
	// With gzip support, serve embedded bytes directly without recompressing.
	req := httptest.NewRequest("GET", "http://127.0.0.1/assets/pre.js", nil)
	req.Header.Set("Accept-Encoding", "gzip")
	gzRec := httptest.NewRecorder()
	h.ServeHTTP(gzRec, req)
	if gzRec.Code != 200 || gzRec.Header().Get("Content-Encoding") != "gzip" || gzRec.Body.String() != buf.String() {
		t.Fatalf("precompressed gzip mismatch: code=%d enc=%q", gzRec.Code, gzRec.Header().Get("Content-Encoding"))
	}
	// Without gzip support, transparently decompress.
	plain := httptest.NewRecorder()
	h.ServeHTTP(plain, httptest.NewRequest("GET", "http://127.0.0.1/assets/pre.js", nil))
	if plain.Code != 200 || plain.Header().Get("Content-Encoding") != "" || plain.Body.String() != payload {
		t.Fatalf("plain decompress mismatch: code=%d len=%d", plain.Code, plain.Body.Len())
	}
}

func TestAssetsServeExplicitMIMEAndETag304AndGzipIndex(t *testing.T) {
	largeIndex := `<html><body>` + strings.Repeat("<span>lgmon</span>", 100) + `<!--LGMON_BOOTSTRAP--></body></html>`
	h := &handler{files: fstest.MapFS{
		"index.html":     {Data: []byte(largeIndex)},
		"assets/mod.js":  {Data: []byte("export const ok = true;\n")},
		"assets/app.css": {Data: []byte("body { margin: 0; }\n")},
	}}

	// Explicit MIME must never depend on Windows registry HKCR overrides.
	jsRec := httptest.NewRecorder()
	h.ServeHTTP(jsRec, httptest.NewRequest("GET", "http://127.0.0.1/assets/mod.js", nil))
	if jsRec.Code != 200 || jsRec.Header().Get("Content-Type") != "text/javascript; charset=utf-8" {
		t.Fatalf("unexpected js content-type: %d %q", jsRec.Code, jsRec.Header().Get("Content-Type"))
	}
	etag := jsRec.Header().Get("ETag")
	if etag == "" {
		t.Fatal("missing ETag on static asset")
	}

	// Matching If-None-Match returns 304 without body.
	revalReq := httptest.NewRequest("GET", "http://127.0.0.1/assets/mod.js", nil)
	revalReq.Header.Set("If-None-Match", etag)
	revalRec := httptest.NewRecorder()
	h.ServeHTTP(revalRec, revalReq)
	if revalRec.Code != http.StatusNotModified || revalRec.Body.Len() != 0 {
		t.Fatalf("expected 304 with empty body, got %d len=%d", revalRec.Code, revalRec.Body.Len())
	}

	// index.html compresses when gzip is accepted while keeping Cache-Control: no-store.
	idxReq := httptest.NewRequest("GET", "http://127.0.0.1/", nil)
	idxReq.Header.Set("Accept-Encoding", "gzip")
	idxRec := httptest.NewRecorder()
	h.ServeHTTP(idxRec, idxReq)
	if idxRec.Code != 200 || idxRec.Header().Get("Content-Encoding") != "gzip" || idxRec.Header().Get("Cache-Control") != "no-store" {
		t.Fatalf("index gzip mismatch: code=%d enc=%q cc=%q", idxRec.Code, idxRec.Header().Get("Content-Encoding"), idxRec.Header().Get("Cache-Control"))
	}
}

type countingFS struct {
	inner fstest.MapFS
	opens atomic.Int64
}

func (c *countingFS) Open(name string) (fs.File, error) {
	c.opens.Add(1)
	return c.inner.Open(name)
}

func TestIndexVariantCachingAndZeroReReadIndexedAssets(t *testing.T) {
	largeIndex := `<html><body>` + strings.Repeat("<span>lgmon</span>", 100) + `<!--LGMON_BOOTSTRAP--></body></html>`
	assetBody := strings.Repeat("export const v = 1;\n", 100)
	cfs := &countingFS{inner: fstest.MapFS{
		"index.html":      {Data: []byte(largeIndex)},
		"assets/app.js":   {Data: []byte(assetBody)},
		"assets/logo.png": {Data: []byte("\x89PNG\r\n\x1a\nfake")},
	}}
	h := initHandler(cfs, nil, nil, func(r *http.Request) (string, bool, bool, error) {
		switch r.RemoteAddr {
		case "127.0.0.1:1":
			return "local-tok", true, false, nil
		case "192.168.1.5:1":
			return "guest-tok", false, true, nil
		default:
			return "", false, false, nil
		}
	})
	opensAfterInit := cfs.opens.Load()

	// Repeated GET / requests for local, guest, and anon reuse cached variants without leaking tokens.
	for _, tc := range []struct {
		remote, wantToken string
		wantGuest         bool
	}{
		{"127.0.0.1:1", "local-tok", false},
		{"192.168.1.5:1", "guest-tok", true},
		{"203.0.113.9:1", "", false},
	} {
		for range 3 {
			req := httptest.NewRequest("GET", "http://127.0.0.1/", nil)
			req.RemoteAddr = tc.remote
			req.Header.Set("Accept-Encoding", "gzip")
			rec := httptest.NewRecorder()
			h.ServeHTTP(rec, req)
			if rec.Code != 200 || rec.Header().Get("Content-Encoding") != "gzip" || rec.Header().Get("Cache-Control") != "no-store" {
				t.Fatalf("remote=%s code=%d enc=%q", tc.remote, rec.Code, rec.Header().Get("Content-Encoding"))
			}
			zr, err := gzip.NewReader(rec.Body)
			if err != nil {
				t.Fatal(err)
			}
			body, err := io.ReadAll(zr)
			_ = zr.Close()
			if err != nil {
				t.Fatal(err)
			}
			text := string(body)
			if tc.wantToken != "" && !strings.Contains(text, tc.wantToken) {
				t.Fatalf("remote=%s missing token %q", tc.remote, tc.wantToken)
			}
			if tc.wantToken == "" && (strings.Contains(text, "local-tok") || strings.Contains(text, "guest-tok")) {
				t.Fatalf("remote=%s leaked token", tc.remote)
			}
			if tc.wantGuest != strings.Contains(text, `"guest":true`) {
				t.Fatalf("remote=%s guest mismatch: %s", tc.remote, text)
			}
		}
	}
	h.indexMu.RLock()
	variants := len(h.indexCache)
	h.indexMu.RUnlock()
	if variants != 3 {
		t.Fatalf("expected 3 cached index variants, got %d", variants)
	}

	// Serving indexed static assets repeatedly must never reopen the underlying FS.
	for range 5 {
		for _, p := range []string{"/assets/app.js", "/assets/logo.png"} {
			req := httptest.NewRequest("GET", "http://127.0.0.1"+p, nil)
			req.Header.Set("Accept-Encoding", "gzip")
			rec := httptest.NewRecorder()
			h.ServeHTTP(rec, req)
			if rec.Code != 200 || rec.Body.Len() == 0 {
				t.Fatalf("%s => %d len=%d", p, rec.Code, rec.Body.Len())
			}
		}
	}
	if got := cfs.opens.Load(); got != opensAfterInit {
		t.Fatalf("indexed assets reopened FS %d times after init", got-opensAfterInit)
	}
}
