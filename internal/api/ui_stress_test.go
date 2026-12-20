// Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor

package api

import (
	"bytes"
	"context"
	"crypto/rand"
	"fmt"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

func TestUIAppearanceAndLangConcurrencyAndSecurityStress100Rounds(t *testing.T) {
	home := t.TempDir()
	broker := NewBroker()
	defer broker.Close()

	policy, err := NewHostPolicy("127.0.0.1:7444", "", nil)
	if err != nil {
		t.Fatalf("NewHostPolicy: %v", err)
	}
	auth, err := NewAuthenticator(AuthOptions{
		Tokens:  TokenLookupFunc(func(context.Context, [32]byte) (Principal, bool, error) { return Principal{}, false, nil }),
		Entropy: rand.Reader,
		Hosts:   policy,
		Now:     time.Now,
	})
	if err != nil {
		t.Fatalf("NewAuthenticator: %v", err)
	}
	actions := map[Operation]Action{}
	for _, r := range Routes() {
		actions[r.ID] = func(context.Context, Request) (any, error) { return map[string]bool{"ok": true}, nil }
	}
	srv, err := NewServer(ServerOptions{
		Now:            func() time.Time { return time.Date(2026, 12, 20, 3, 0, 0, 0, time.UTC) },
		Broker:         broker,
		Auth:           auth,
		Actions:        actions,
		LangFile:       filepath.Join(home, "ui-lang.txt"),
		AppearanceFile: filepath.Join(home, "ui-appearance.json"),
	})
	if err != nil {
		t.Fatalf("NewServer: %v", err)
	}

	localReq := httptest.NewRequest(http.MethodGet, "http://127.0.0.1:7444/api/v1/session", nil)
	localReq.RemoteAddr = "127.0.0.1:50000"
	token, ok, err := auth.LocalSession(localReq)
	if err != nil || !ok {
		t.Fatalf("LocalSession: %v %v", ok, err)
	}

	// 100 concurrent rounds hammering GET/PUT /api/v1/ui/appearance & /api/v1/ui/lang.
	var wg sync.WaitGroup
	errs := make(chan error, 200)
	for g := 0; g < 10; g++ {
		wg.Add(1)
		go func(worker int) {
			defer wg.Done()
			for i := 0; i < 10; i++ {
				body := fmt.Sprintf(`{"appearance":{"accent":"custom","buttonStyle":"glass","seq":%d},"schemes":[]}`, worker*10+i)
				req := httptest.NewRequest(http.MethodPut, "http://127.0.0.1:7444/api/v1/ui/appearance", strings.NewReader(body))
				req.RemoteAddr = "127.0.0.1:50000"
				req.Header.Set("Authorization", "Bearer "+token)
				rec := httptest.NewRecorder()
				srv.ServeHTTP(rec, req)
				if rec.Code != 200 {
					errs <- fmt.Errorf("appearance PUT status=%d body=%s", rec.Code, rec.Body.String())
					return
				}

				getReq := httptest.NewRequest(http.MethodGet, "http://127.0.0.1:7444/api/v1/ui/appearance", nil)
				getReq.RemoteAddr = "127.0.0.1:50000"
				getReq.Header.Set("Authorization", "Bearer "+token)
				getRec := httptest.NewRecorder()
				srv.ServeHTTP(getRec, getReq)
				if getRec.Code != 200 {
					errs <- fmt.Errorf("appearance GET status=%d", getRec.Code)
					return
				}

				langTag := "zh-Hans-CN"
				if (worker+i)%2 == 0 {
					langTag = "en-GB"
				}
				langReq := httptest.NewRequest(http.MethodPut, "http://127.0.0.1:7444/api/v1/ui/lang", strings.NewReader(fmt.Sprintf(`{"lang":%q}`, langTag)))
				langReq.RemoteAddr = "127.0.0.1:50000"
				langReq.Header.Set("Authorization", "Bearer "+token)
				langRec := httptest.NewRecorder()
				srv.ServeHTTP(langRec, langReq)
				if langRec.Code != 200 {
					errs <- fmt.Errorf("lang PUT %q status=%d body=%s", langTag, langRec.Code, langRec.Body.String())
					return
				}
			}
		}(g)
	}
	wg.Wait()
	close(errs)
	for err := range errs {
		t.Fatal(err)
	}

	// Adversarial payloads: oversized >256KiB, non-object appearance, non-array schemes, unsupported lang.
	big := `{"appearance":{"pad":"` + strings.Repeat("a", maxUIAppearanceBytes+2048) + `"}}`
	for _, tc := range []struct {
		path string
		body string
	}{
		{"/api/v1/ui/appearance", big},
		{"/api/v1/ui/appearance", `{"appearance":[]}`},
		{"/api/v1/ui/appearance", `{"schemes":{}}`},
		{"/api/v1/ui/appearance", `{invalid`},
		{"/api/v1/ui/lang", `{"lang":"fr-FR"}`},
		{"/api/v1/ui/lang", `{"lang":""}`},
	} {
		req := httptest.NewRequest(http.MethodPut, "http://127.0.0.1:7444"+tc.path, bytes.NewBufferString(tc.body))
		req.RemoteAddr = "127.0.0.1:50000"
		req.Header.Set("Authorization", "Bearer "+token)
		rec := httptest.NewRecorder()
		srv.ServeHTTP(rec, req)
		if rec.Code != 400 {
			t.Fatalf("expected 400 for %s (%d bytes), got %d: %s", tc.path, len(tc.body), rec.Code, rec.Body.String())
		}
	}
}
