//go:build webui

// Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor

package web

import (
	"io/fs"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestProductionBundleContainsEntryAndCanBeServedWithoutDisk(t *testing.T) {
	files, err := assets()
	if err != nil {
		t.Fatal(err)
	}
	data, err := fs.ReadFile(files, "index.html")
	if err != nil || !strings.Contains(string(data), "<!--LGMON_BOOTSTRAP-->") {
		t.Fatalf("missing production bootstrap entry: %v", err)
	}
	plainJS, _ := fs.Glob(files, "assets/*.js")
	gzJS, _ := fs.Glob(files, "assets/*.js.gz")
	entries := make([]string, 0, len(plainJS)+len(gzJS))
	entries = append(entries, plainJS...)
	for _, name := range gzJS {
		entries = append(entries, strings.TrimSuffix(name, ".gz"))
	}
	if len(entries) == 0 {
		t.Fatal("production JavaScript is missing")
	}
	h := NewHandler(nil)
	for _, name := range append([]string{""}, entries...) {
		w := httptest.NewRecorder()
		h.ServeHTTP(w, httptest.NewRequest("GET", "http://127.0.0.1/"+name, nil))
		if w.Code != 200 || w.Body.Len() == 0 {
			t.Fatalf("embedded asset %s unavailable: %d", name, w.Code)
		}
		if name != "" {
			req := httptest.NewRequest("GET", "http://127.0.0.1/"+name, nil)
			req.Header.Set("Accept-Encoding", "gzip")
			gw := httptest.NewRecorder()
			h.ServeHTTP(gw, req)
			if gw.Code != 200 || gw.Body.Len() == 0 {
				t.Fatalf("embedded gzip asset %s unavailable: %d", name, gw.Code)
			}
		}
	}
}
