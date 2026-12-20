// Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor

package api

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"
	"time"
)

func TestUIAppearanceSyncAndGuestReadOnly(t *testing.T) {
	appearanceFile := filepath.Join(t.TempDir(), "data", "ui-appearance.json")
	broker := NewBroker()
	defer broker.Close()

	policy, err := NewHostPolicy("0.0.0.0:7444", "", []string{"192.168.1.10"})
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
	auth.SetLANWeb(true)

	actions := map[Operation]Action{}
	for _, r := range Routes() {
		actions[r.ID] = func(context.Context, Request) (any, error) { return map[string]bool{"ok": true}, nil }
	}

	srv, err := NewServer(ServerOptions{
		Auth:           auth,
		Broker:         broker,
		Now:            time.Now,
		Actions:        actions,
		AppearanceFile: appearanceFile,
	})
	if err != nil {
		t.Fatalf("NewServer: %v", err)
	}

	localReq := httptest.NewRequest(http.MethodGet, "http://127.0.0.1:7444/api/v1/session", nil)
	localReq.RemoteAddr = "127.0.0.1:50000"
	localToken, localOK, err := auth.LocalSession(localReq)
	if err != nil || !localOK {
		t.Fatalf("LocalSession failed: %v %v", localOK, err)
	}

	// Default appearance is empty JSON object.
	getReq := httptest.NewRequest(http.MethodGet, "http://127.0.0.1:7444/api/v1/ui/appearance", nil)
	getReq.RemoteAddr = "127.0.0.1:50000"
	getReq.Header.Set("Authorization", "Bearer "+localToken)
	getRec := httptest.NewRecorder()
	srv.ServeHTTP(getRec, getReq)
	if getRec.Code != 200 {
		t.Fatalf("GET /api/v1/ui/appearance = %d: %s", getRec.Code, getRec.Body.String())
	}

	ch, unsub := broker.subscribe(true, time.Now())
	defer unsub()

	body := `{"appearance":{"accent":"violet","buttonStyle":"glass"},"schemes":[{"id":"s1","name":"Glass","appearance":{"accent":"violet"}}]}`
	putReq := httptest.NewRequest(http.MethodPut, "http://127.0.0.1:7444/api/v1/ui/appearance", bytes.NewBufferString(body))
	putReq.RemoteAddr = "127.0.0.1:50000"
	putReq.Header.Set("Authorization", "Bearer "+localToken)
	putRec := httptest.NewRecorder()
	srv.ServeHTTP(putRec, putReq)
	if putRec.Code != 200 {
		t.Fatalf("PUT /api/v1/ui/appearance = %d: %s", putRec.Code, putRec.Body.String())
	}

	select {
	case ev := <-ch:
		if ev.Name != "appearance" {
			t.Fatalf("expected SSE event appearance, got %q", ev.Name)
		}
	case <-time.After(time.Second):
		t.Fatal("timed out waiting for SSE appearance broadcast")
	}

	reloaded := newUIAppearanceStore(appearanceFile)
	got := reloaded.get()
	if got.UpdatedAt == 0 || !bytes.Contains(got.Appearance, []byte(`"violet"`)) {
		t.Fatalf("expected persisted appearance, got %+v", got)
	}

	// Reject malformed appearance type.
	badReq := httptest.NewRequest(http.MethodPut, "http://127.0.0.1:7444/api/v1/ui/appearance", bytes.NewBufferString(`{"appearance":[1,2]}`))
	badReq.RemoteAddr = "127.0.0.1:50000"
	badReq.Header.Set("Authorization", "Bearer "+localToken)
	badRec := httptest.NewRecorder()
	srv.ServeHTTP(badRec, badReq)
	if badRec.Code != 400 {
		t.Fatalf("expected 400 for non-object appearance, got %d", badRec.Code)
	}

	// LAN guest cannot mutate host appearance.
	guestReq := httptest.NewRequest(http.MethodGet, "http://192.168.1.10:7444/", nil)
	guestReq.RemoteAddr = "192.168.1.55:51234"
	guestToken, _, guest, err := auth.WebSession(guestReq)
	if err != nil || guestToken == "" || !guest {
		t.Fatalf("expected LAN guest session, got token=%q guest=%v err=%v", guestToken, guest, err)
	}
	guestPut := httptest.NewRequest(http.MethodPut, "http://192.168.1.10:7444/api/v1/ui/appearance", bytes.NewBufferString(body))
	guestPut.RemoteAddr = "192.168.1.55:51234"
	guestPut.Header.Set("Authorization", "Bearer "+guestToken)
	guestRec := httptest.NewRecorder()
	srv.ServeHTTP(guestRec, guestPut)
	if guestRec.Code != 403 {
		t.Fatalf("expected 403 for LAN guest PUT /api/v1/ui/appearance, got %d", guestRec.Code)
	}

	var check uiAppearancePayload
	if err := json.Unmarshal(putRec.Body.Bytes(), &check); err != nil || check.UpdatedAt == 0 {
		t.Fatalf("expected updatedAt in response, got %s", putRec.Body.String())
	}

	// LAN guest cannot read host saved schemes either (consistent with SSE local-only gating).
	guestGet := httptest.NewRequest(http.MethodGet, "http://192.168.1.10:7444/api/v1/ui/appearance", nil)
	guestGet.RemoteAddr = "192.168.1.55:51234"
	guestGet.Header.Set("Authorization", "Bearer "+guestToken)
	guestGetRec := httptest.NewRecorder()
	srv.ServeHTTP(guestGetRec, guestGet)
	if guestGetRec.Code != 403 {
		t.Fatalf("expected 403 for LAN guest GET /api/v1/ui/appearance, got %d", guestGetRec.Code)
	}

	// Partial PUT omitting schemes must preserve existing saved schemes.
	partialPut := httptest.NewRequest(http.MethodPut, "http://127.0.0.1:7444/api/v1/ui/appearance", bytes.NewBufferString(`{"appearance":{"accent":"coral"}}`))
	partialPut.RemoteAddr = "127.0.0.1:50000"
	partialPut.Header.Set("Authorization", "Bearer "+localToken)
	partialRec := httptest.NewRecorder()
	srv.ServeHTTP(partialRec, partialPut)
	if partialRec.Code != 200 || !bytes.Contains(partialRec.Body.Bytes(), []byte(`"s1"`)) {
		t.Fatalf("expected partial PUT to preserve schemes, got %d: %s", partialRec.Code, partialRec.Body.String())
	}

	// Deeply nested JSON must be rejected with 400.
	deep := `{"appearance":{"a":` + string(bytes.Repeat([]byte("["), 20)) + `1` + string(bytes.Repeat([]byte("]"), 20)) + `}}`
	deepPut := httptest.NewRequest(http.MethodPut, "http://127.0.0.1:7444/api/v1/ui/appearance", bytes.NewBufferString(deep))
	deepPut.RemoteAddr = "127.0.0.1:50000"
	deepPut.Header.Set("Authorization", "Bearer "+localToken)
	deepRec := httptest.NewRecorder()
	srv.ServeHTTP(deepRec, deepPut)
	if deepRec.Code != 400 {
		t.Fatalf("expected 400 for deeply nested appearance, got %d", deepRec.Code)
	}
}

func TestReadOnlyRemoteTokenCannotMutateUIAppearanceOrLang(t *testing.T) {
	dir := t.TempDir()
	broker := NewBroker()
	defer broker.Close()

	policy, err := NewHostPolicy("0.0.0.0:7444", "", []string{"192.168.1.10"})
	if err != nil {
		t.Fatalf("NewHostPolicy: %v", err)
	}
	auth, err := NewAuthenticator(AuthOptions{
		Tokens: TokenLookupFunc(func(context.Context, [32]byte) (Principal, bool, error) {
			return Principal{Name: "readonly-agent", Scope: ScopeRead, Local: false, Guest: false}, true, nil
		}),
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
		Auth:           auth,
		Broker:         broker,
		Now:            time.Now,
		Actions:        actions,
		AppearanceFile: filepath.Join(dir, "ui-appearance.json"),
		LangFile:       filepath.Join(dir, "ui-lang"),
	})
	if err != nil {
		t.Fatalf("NewServer: %v", err)
	}

	reqApp := httptest.NewRequest(http.MethodPut, "http://192.168.1.10:7444/api/v1/ui/appearance", bytes.NewBufferString(`{"appearance":{"accent":"coral"},"schemes":[]}`))
	reqApp.RemoteAddr = "192.168.1.99:55555"
	reqApp.Header.Set("Authorization", "Bearer lgm_fake_readonly_token")
	recApp := httptest.NewRecorder()
	srv.ServeHTTP(recApp, reqApp)
	if recApp.Code != 403 {
		t.Fatalf("expected 403 for ScopeRead remote token PUT /api/v1/ui/appearance, got %d: %s", recApp.Code, recApp.Body.String())
	}

	reqLang := httptest.NewRequest(http.MethodPut, "http://192.168.1.10:7444/api/v1/ui/lang", bytes.NewBufferString(`{"lang":"en"}`))
	reqLang.RemoteAddr = "192.168.1.99:55555"
	reqLang.Header.Set("Authorization", "Bearer lgm_fake_readonly_token")
	recLang := httptest.NewRecorder()
	srv.ServeHTTP(recLang, reqLang)
	if recLang.Code != 403 {
		t.Fatalf("expected 403 for ScopeRead remote token PUT /api/v1/ui/lang, got %d: %s", recLang.Code, recLang.Body.String())
	}
}
