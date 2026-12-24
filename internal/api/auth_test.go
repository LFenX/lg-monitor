// Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor

package api

import (
	"bytes"
	"context"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func authFixture(t *testing.T) (*Authenticator, *bytes.Buffer) {
	t.Helper()
	hosts, err := NewHostPolicy("127.0.0.1:7444", "http://monitor.example.test", []string{"100.64.0.4"})
	if err != nil {
		t.Fatal(err)
	}
	values := map[[32]byte]Principal{}
	for _, scope := range []Scope{ScopeRead, ScopeConfig, ScopeAdmin} {
		values[TokenHash("fake-"+string(scope))] = Principal{Name: "fake-" + string(scope), Scope: scope}
	}
	var logs bytes.Buffer
	auth, err := NewAuthenticator(AuthOptions{Tokens: TokenLookupFunc(func(_ context.Context, hash [32]byte) (Principal, bool, error) {
		value, ok := values[hash]
		return value, ok, nil
	}), Entropy: bytes.NewReader(make([]byte, 32)), Hosts: hosts, Logger: slog.New(slog.NewJSONHandler(&logs, nil))})
	if err != nil {
		t.Fatal(err)
	}
	return auth, &logs
}

func TestDeclaredScopeHierarchyAndHeaderOnlyAuthentication(t *testing.T) {
	auth, logs := authFixture(t)
	for _, minimum := range []Scope{ScopeRead, ScopeConfig, ScopeAdmin} {
		handler, err := auth.Protect(minimum, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if _, ok := CurrentPrincipal(r.Context()); !ok {
				t.Fatal("missing principal")
			}
			w.WriteHeader(204)
		}))
		if err != nil {
			t.Fatal(err)
		}
		for _, provided := range []string{"", "unknown", "read", "config", "admin"} {
			r := httptest.NewRequest("POST", "http://monitor.example.test/api/v1/fake?access_token=fake-admin", strings.NewReader("SECRET_BODY_MUST_NOT_BE_LOGGED"))
			r.RemoteAddr = "192.0.2.1:1234"
			if provided != "" {
				r.Header.Set("Authorization", "Bearer fake-"+provided)
			}
			w := httptest.NewRecorder()
			handler.ServeHTTP(w, r)
			want := 204
			if provided == "" || provided == "unknown" {
				want = 401
			} else if !Scope(provided).Allows(minimum) {
				want = 403
			}
			if w.Code != want {
				t.Fatalf("minimum=%s provided=%s got=%d body=%s", minimum, provided, w.Code, w.Body.String())
			}
			if want == 401 && !strings.Contains(w.Body.String(), "unauthorized") {
				t.Fatal("wrong authentication error")
			}
			if want == 403 && (!strings.Contains(w.Body.String(), "insufficient_scope") || !strings.Contains(w.Body.String(), "lgmon token create --scope")) {
				t.Fatal("permission error has no guidance")
			}
			if w.Header().Get("Access-Control-Allow-Origin") != "" {
				t.Fatal("CORS was enabled")
			}
		}
	}
	if strings.Contains(logs.String(), "SECRET_BODY_MUST_NOT_BE_LOGGED") || strings.Contains(logs.String(), "access_token") {
		t.Fatal("audit leaked request body or query")
	}
	if !strings.Contains(logs.String(), `"tokenName":"fake-config"`) || !strings.Contains(logs.String(), `"status":403`) {
		t.Fatal("privileged requests were not audited")
	}
	if _, err := auth.Protect("", http.NotFoundHandler()); err == nil {
		t.Fatal("undeclared permission accepted")
	}
}

func TestLocalSessionRequiresDirectLoopbackAndRemainsReadOnly(t *testing.T) {
	auth, _ := authFixture(t)
	local := httptest.NewRequest("GET", "http://127.0.0.1:7444/", nil)
	local.RemoteAddr = "127.0.0.1:1234"
	value, ok, err := auth.LocalSession(local)
	if err != nil || !ok || value == "" {
		t.Fatalf("local session not issued: %t %v", ok, err)
	}
	for _, scope := range []Scope{ScopeRead, ScopeConfig, ScopeAdmin} {
		handler, err := auth.Protect(scope, http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(204) }))
		if err != nil {
			t.Fatal(err)
		}
		r := local.Clone(context.Background())
		r.Header.Set("Authorization", "Bearer "+value)
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, r)
		want := 403
		if scope == ScopeRead {
			want = 204
		}
		if w.Code != want {
			t.Fatalf("local read session gained %s: %d", scope, w.Code)
		}
	}
	for _, proxy := range []string{"Forwarded", "X-Forwarded-For", "X-Forwarded-Host", "CF-Connecting-IP", "Via"} {
		r := local.Clone(context.Background())
		r.Header.Set(proxy, "fake-proxy")
		if _, ok, err := auth.LocalSession(r); err != nil || ok {
			t.Fatalf("proxied session issued: %s %v", proxy, err)
		}
	}
	public := local.Clone(context.Background())
	public.Host = "monitor.example.test"
	if _, ok, err := auth.LocalSession(public); err != nil || ok {
		t.Fatal("public hostname received loopback session")
	}
	remote := local.Clone(context.Background())
	remote.RemoteAddr = "192.0.2.1:1234"
	remote.Header.Set("Authorization", "Bearer "+value)
	handler, _ := auth.Protect(ScopeRead, http.NotFoundHandler())
	w := httptest.NewRecorder()
	handler.ServeHTTP(w, remote)
	if w.Code != 401 {
		t.Fatal("local token replayed remotely")
	}
	cookie := local.Clone(context.Background())
	cookie.AddCookie(&http.Cookie{Name: "lgmon_local_session", Value: value})
	w = httptest.NewRecorder()
	handler.ServeHTTP(w, cookie)
	if w.Code != 401 || len(w.Result().Cookies()) != 0 {
		t.Fatal("Cookie authentication accepted")
	}
}

func TestHostAndOriginWhitelistRejectsDNSRebinding(t *testing.T) {
	auth, _ := authFixture(t)
	handler, _ := auth.Protect(ScopeRead, http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(204) }))
	for _, tc := range []struct {
		host, origin string
		want         int
	}{{"evil.invalid:7444", "", 403}, {"127.0.0.1:7444", "http://evil.invalid", 403}, {"100.64.0.4:7444", "http://100.64.0.4:7444", 204}, {"[::1]:7444", "http://localhost:7444", 204}, {"monitor.example.test", "null", 403}} {
		r := httptest.NewRequest("GET", "http://127.0.0.1:7444/api/v1/targets", nil)
		r.Host = tc.host
		r.RemoteAddr = "127.0.0.1:1234"
		r.Header.Set("Authorization", "Bearer fake-read")
		if tc.origin != "" {
			r.Header.Set("Origin", tc.origin)
		}
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, r)
		if w.Code != tc.want || (tc.want == 403 && !strings.Contains(w.Body.String(), "forbidden_host")) {
			t.Fatalf("host/origin decision: %+v %d %s", tc, w.Code, w.Body.String())
		}
	}
}

func TestLocalSessionOnlyUsesTheThreeExplicitLoopbackHosts(t *testing.T) {
	auth, _ := authFixture(t)
	policy, err := NewHostPolicy("127.0.0.2:7444", "", nil)
	if err != nil {
		t.Fatal(err)
	}
	if err := auth.SetHosts(policy); err != nil {
		t.Fatal(err)
	}
	request := httptest.NewRequest("GET", "http://127.0.0.2:7444/", nil)
	request.RemoteAddr = "127.0.0.1:1234"
	if _, ok, err := auth.LocalSession(request); err != nil || ok {
		t.Fatalf("unlisted loopback alias received local session: %t %v", ok, err)
	}
}

func TestSmallJSONETag304AndMetricsHistoryAutoETagSkip(t *testing.T) {
	// Empty JSON array (<256B) emits weak ETag and answers If-None-Match with 304 Not Modified.
	r1 := httptest.NewRequest("GET", "http://127.0.0.1:7444/api/v1/alerts", nil)
	w1 := httptest.NewRecorder()
	writeJSONForRequest(w1, r1, 200, []string{})
	etag := w1.Header().Get("ETag")
	if w1.Code != 200 || !strings.HasPrefix(etag, `W/"`) || strings.TrimSpace(w1.Body.String()) != "[]" {
		t.Fatalf("small JSON missing weak ETag: code=%d etag=%q body=%q", w1.Code, etag, w1.Body.String())
	}

	r2 := httptest.NewRequest("GET", "http://127.0.0.1:7444/api/v1/alerts", nil)
	r2.Header.Set("If-None-Match", etag)
	w2 := httptest.NewRecorder()
	writeJSONForRequest(w2, r2, 200, []string{})
	if w2.Code != http.StatusNotModified || w2.Body.Len() != 0 {
		t.Fatalf("small JSON 304 failed: code=%d len=%d", w2.Code, w2.Body.Len())
	}

	// /api/v1/metrics and .../history skip auto FNV-64a ETag hashing when If-None-Match is absent.
	for _, p := range []string{"/api/v1/metrics", "/api/v1/targets/c1/web/history"} {
		req := httptest.NewRequest("GET", "http://127.0.0.1:7444"+p, nil)
		rec := httptest.NewRecorder()
		writeJSONForRequest(rec, req, 200, map[string]string{"data": strings.Repeat("x", 400)})
		if rec.Code != 200 || rec.Header().Get("ETag") != "" {
			t.Fatalf("%s unexpectedly computed ETag without If-None-Match: %q", p, rec.Header().Get("ETag"))
		}
	}

	// PrecomputedETag + CheckETag short-circuits 304 without marshaling the payload.
	req := Request{IfNoneMatch: `W/"rev-7"`}
	nm, matched := CheckETag(req, `W/"rev-7"`)
	if !matched {
		t.Fatal("CheckETag should match identical weak ETag")
	}
	w3 := httptest.NewRecorder()
	writeJSONForRequest(w3, httptest.NewRequest("GET", "http://127.0.0.1:7444/api/v1/config/rules", nil), 200, nm)
	if w3.Code != http.StatusNotModified || w3.Header().Get("ETag") != `W/"rev-7"` || w3.Body.Len() != 0 {
		t.Fatalf("NotModified write failed: code=%d etag=%q len=%d", w3.Code, w3.Header().Get("ETag"), w3.Body.Len())
	}

	// PrecomputedETag also skips JSON encoding when If-None-Match matches.
	r4 := httptest.NewRequest("GET", "http://127.0.0.1:7444/api/v1/config/rules", nil)
	r4.Header.Set("If-None-Match", `W/"rev-9"`)
	w4 := httptest.NewRecorder()
	writeJSONForRequest(w4, r4, 200, PrecomputedETag{ETag: `W/"rev-9"`, Value: func() {}})
	if w4.Code != http.StatusNotModified || w4.Body.Len() != 0 {
		t.Fatalf("PrecomputedETag did not short-circuit before encoding: code=%d", w4.Code)
	}
}
