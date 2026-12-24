// Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor

package web

import (
	"crypto/sha256"
	_ "embed"
	"encoding/hex"
	"net/http"
	"strconv"
	"sync"
)

//go:embed lgmon.js
var htmlSDK string

const htmlFramePolicy = "sandbox allow-scripts; default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; connect-src 'none'; frame-src 'none'; worker-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'"

type prebuiltHTMLAsset struct {
	plain, gz []byte
	etag      string
}

var (
	htmlAssetsOnce sync.Once
	sdkAsset       prebuiltHTMLAsset
	frameAsset     prebuiltHTMLAsset
)

func initHTMLAssets() {
	htmlAssetsOnce.Do(func() {
		build := func(content string) prebuiltHTMLAsset {
			plain := []byte(content)
			gz, _ := gzipBytes(plain)
			sum := sha256.Sum256(plain)
			return prebuiltHTMLAsset{plain: plain, gz: gz, etag: `"` + hex.EncodeToString(sum[:10]) + `"`}
		}
		sdkAsset = build(htmlSDK)
		frameAsset = build(`<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>HTML 面板</title><style>:root{color-scheme:light;--lgmon-bg:#fff;--lgmon-text:#17223b;--lgmon-border:#dde3eb}html[data-theme=dark]{color-scheme:dark;--lgmon-bg:#121a29;--lgmon-text:#e0e8f4;--lgmon-border:#354052}body{margin:16px;background:var(--lgmon-bg);color:var(--lgmon-text);font:14px/1.6 system-ui,sans-serif;overflow-wrap:anywhere}*{box-sizing:border-box}</style></head><body><main id="lgmon-content"></main><script>` + htmlSDK + `</script></body></html>`)
	})
}

func serveHTMLFramework(w http.ResponseWriter, r *http.Request) bool {
	if r.URL.Path != "/lgmon.js" && r.URL.Path != "/lgmon-frame.html" {
		return false
	}
	if r.URL.RawQuery != "" {
		http.Error(w, "HTML 框架资源不接受查询参数", http.StatusBadRequest)
		return true
	}
	initHTMLAssets()
	// Allow private browser revalidation so the precomputed ETag can return 304 Not Modified.
	w.Header().Set("Cache-Control", "private, no-cache")
	w.Header().Add("Vary", "Accept-Encoding")
	asset := sdkAsset
	if r.URL.Path == "/lgmon.js" {
		w.Header().Set("Content-Type", "text/javascript; charset=utf-8")
	} else {
		w.Header().Del("X-Frame-Options")
		w.Header().Set("Content-Security-Policy", htmlFramePolicy)
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		asset = frameAsset
	}
	w.Header().Set("ETag", asset.etag)
	if etagMatches(r.Header.Get("If-None-Match"), asset.etag) {
		w.WriteHeader(http.StatusNotModified)
		return true
	}
	payload := asset.plain
	if len(asset.gz) > 0 && acceptsGzip(r) {
		w.Header().Set("Content-Encoding", "gzip")
		payload = asset.gz
	}
	w.Header().Set("Content-Length", strconv.Itoa(len(payload)))
	if r.Method != http.MethodHead {
		_, _ = w.Write(payload)
	}
	return true
}
