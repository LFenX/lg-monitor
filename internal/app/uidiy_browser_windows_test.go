//go:build windows && integration && webui

// Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor

package app

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"
)

func TestNativeUIDIYI18nRollbackBrowser(t *testing.T) {
	when := time.Date(2026, 12, 20, 2, 0, 0, 0, time.UTC)
	v44Bytes := []byte("FAKE_INSTALLER_0_44_1")
	v45Bytes := []byte("FAKE_INSTALLER_0_45_0")
	sum44 := sha256.Sum256(v44Bytes)
	sum45 := sha256.Sum256(v45Bytes)

	var feedServer *httptest.Server
	feedServer = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/releases":
			_ = json.NewEncoder(w).Encode([]map[string]any{
				{
					"tag_name":     "v0.45.0",
					"body":         "UIDIY studio, bilingual i18n architecture, and version rollback",
					"html_url":     feedServer.URL + "/tag/v0.45.0",
					"published_at": "2026-12-20T00:00:00Z",
					"assets": []map[string]any{
						{"name": "lgmon-setup-0.45.0.exe", "browser_download_url": feedServer.URL + "/setup/0.45.0", "size": len(v45Bytes)},
						{"name": "SHA256SUMS", "browser_download_url": feedServer.URL + "/sums/0.45.0"},
					},
				},
				{
					"tag_name":     "v0.44.1",
					"body":         "Historical release prior to rollback UI",
					"html_url":     feedServer.URL + "/tag/v0.44.1",
					"published_at": "2026-12-10T00:00:00Z",
					"assets": []map[string]any{
						{"name": "lgmon-setup-0.44.1.exe", "browser_download_url": feedServer.URL + "/setup/0.44.1", "size": len(v44Bytes)},
						{"name": "SHA256SUMS", "browser_download_url": feedServer.URL + "/sums/0.44.1"},
					},
				},
			})
		case "/sums/0.45.0":
			_, _ = w.Write([]byte(hex.EncodeToString(sum45[:]) + "  lgmon-setup-0.45.0.exe\n"))
		case "/sums/0.44.1":
			_, _ = w.Write([]byte(hex.EncodeToString(sum44[:]) + "  lgmon-setup-0.44.1.exe\n"))
		default:
			http.NotFound(w, r)
		}
	}))
	t.Cleanup(feedServer.Close)

	f := newAPIFixtureWithHTTPClock(t, when, time.Now)
	f.backend.options.Version = "0.45.0"
	f.backend.options.UpdateFeed = feedServer.URL + "/releases"
	f.backend.options.UpdateClient = feedServer.Client()
	runNativeWebBrowser(t, f, "uidiy-i18n-rollback.spec.ts")
}
