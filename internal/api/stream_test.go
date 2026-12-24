// Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor

package api

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/LFenX/lg-monitor/internal/store"
)

type fakeStreamTicker struct {
	ticks   chan time.Time
	stopped bool
}

func (t *fakeStreamTicker) C() <-chan time.Time { return t.ticks }
func (t *fakeStreamTicker) Stop()               { t.stopped = true }

type fakeStreamClock struct{ ticker *fakeStreamTicker }

func (c fakeStreamClock) NewTicker(time.Duration) StreamTicker { return c.ticker }

type streamWriter struct {
	headers http.Header
	buffer  bytes.Buffer
	frames  chan string
}

func (w *streamWriter) Header() http.Header         { return w.headers }
func (w *streamWriter) WriteHeader(int)             {}
func (w *streamWriter) Write(p []byte) (int, error) { return w.buffer.Write(p) }
func (w *streamWriter) Flush()                      { w.frames <- w.buffer.String(); w.buffer.Reset() }

func receiveFrame(t *testing.T, frames <-chan string) string {
	t.Helper()
	select {
	case frame := <-frames:
		return frame
	case <-time.After(time.Second):
		t.Fatal("SSE did not flush")
		return ""
	}
}

func TestSSEPublishesAllEventKindsAndReleasesCancelledSubscriber(t *testing.T) {
	ticker := &fakeStreamTicker{ticks: make(chan time.Time, 1)}
	s := serverFixture(t, func(opts *ServerOptions) { opts.StreamClock = fakeStreamClock{ticker} })
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	r := httptest.NewRequest("GET", "http://127.0.0.1:7444/api/v1/stream", nil).WithContext(ctx)
	r.Header.Set("Authorization", "Bearer fake-read")
	w := &streamWriter{headers: http.Header{}, frames: make(chan string, 10)}
	done := make(chan struct{})
	go func() { defer close(done); s.ServeHTTP(w, r) }()
	if frame := receiveFrame(t, w.frames); frame != ": connected\n\n" || !strings.HasPrefix(w.headers.Get("Content-Type"), "text/event-stream") {
		t.Fatal("SSE handshake missing")
	}
	for _, kind := range []string{"target", "alert", "sample", "ruleErrors", "cardAction"} {
		if err := s.options.Broker.Publish(kind, map[string]string{"value": "line\nvalue"}); err != nil {
			t.Fatal(err)
		}
		frame := receiveFrame(t, w.frames)
		if !strings.Contains(frame, "event: "+kind+"\n") || !strings.Contains(frame, `{"value":"line\nvalue"}`) {
			t.Fatalf("event framing: %q", frame)
		}
	}
	ticker.ticks <- time.Time{}
	if frame := receiveFrame(t, w.frames); frame != ": heartbeat\n\n" {
		t.Fatal("missing heartbeat")
	}
	cancel()
	select {
	case <-done:
	case <-time.After(time.Second):
		t.Fatal("SSE did not stop on cancellation")
	}
	if !ticker.stopped || len(s.options.Broker.clients) != 0 {
		t.Fatal("SSE subscriber or ticker leaked")
	}
}

func TestBrokerDropsSlowReadersWithoutBlockingIngestion(t *testing.T) {
	b := NewBroker()
	events, unsubscribe := b.subscribe(false, time.Time{})
	defer unsubscribe()
	// Slow readers overflowing on high-frequency sample events drop excess samples instead of disconnecting.
	for i := 0; i < 70; i++ {
		if err := b.Publish("sample", i); err != nil {
			t.Fatal(err)
		}
	}
	if len(b.clients) != 1 || len(events) != 64 {
		t.Fatalf("sample overflow should drop frames while keeping subscriber attached: clients=%d buffered=%d", len(b.clients), len(events))
	}
	// Overflowing on a state-change event still disconnects the slow reader so it resets and reloads a snapshot.
	if err := b.Publish("target", map[string]string{"id": "web"}); err != nil {
		t.Fatal(err)
	}
	count := 0
	for range events {
		count++
	}
	if count != 64 || len(b.clients) != 0 || b.sampleSubscribers != 0 {
		t.Fatalf("overflowing subscriber stayed attached: count=%d clients=%d sampleSubs=%d", count, len(b.clients), b.sampleSubscribers)
	}
	b.Close()
	if err := b.Publish("sample", 1); err == nil {
		t.Fatal("closed broker accepted an event")
	}
}

func TestSSEStopsWhenPersistentTokenIsRevoked(t *testing.T) {
	active := true
	ticker := &fakeStreamTicker{ticks: make(chan time.Time, 1)}
	s := serverFixture(t, func(opts *ServerOptions) {
		opts.StreamClock = fakeStreamClock{ticker}
		opts.Auth.tokens = TokenLookupFunc(func(context.Context, [32]byte) (Principal, bool, error) {
			return Principal{Name: "fake", Scope: ScopeRead}, active, nil
		})
	})
	r := httptest.NewRequest("GET", "http://127.0.0.1:7444/api/v1/stream", nil)
	r.Header.Set("Authorization", "Bearer fake-read")
	w := &streamWriter{headers: http.Header{}, frames: make(chan string, 10)}
	done := make(chan struct{})
	go func() { defer close(done); s.ServeHTTP(w, r) }()
	receiveFrame(t, w.frames)
	active = false
	ticker.ticks <- time.Time{}
	select {
	case <-done:
	case <-time.After(time.Second):
		t.Fatal("revoked token kept receiving live data")
	}
}

func TestRevealReachesOnlyPagesOpenOnThisComputer(t *testing.T) {
	s := serverFixture(t, func(opts *ServerOptions) {
		opts.StreamClock = fakeStreamClock{&fakeStreamTicker{ticks: make(chan time.Time, 1)}}
	})
	local := httptest.NewRequest("GET", "http://127.0.0.1:7444/", nil)
	local.RemoteAddr = "127.0.0.1:1234"
	session, ok, err := s.options.Auth.LocalSession(local)
	if err != nil || !ok {
		t.Fatalf("local session: %t %v", ok, err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	open := func(token, peer string) *streamWriter {
		r := httptest.NewRequest("GET", "http://127.0.0.1:7444/api/v1/stream", nil).WithContext(ctx)
		r.RemoteAddr = peer
		r.Header.Set("Authorization", "Bearer "+token)
		w := &streamWriter{headers: http.Header{}, frames: make(chan string, 10)}
		go s.ServeHTTP(w, r)
		if frame := receiveFrame(t, w.frames); frame != ": connected\n\n" {
			t.Fatalf("handshake %q", frame)
		}
		return w
	}
	here := open(session, "127.0.0.1:1234")
	saved := open("fake-read", "127.0.0.1:1235")
	colleague := open("fake-read", "192.0.2.1:1234")
	for _, body := range []string{`{"hash":"javascript:x"}`, `{"nonce":"zz"}`, `{"hash":"#/boards/` + strings.Repeat("x", 300) + `"}`} {
		if w := apiRequest(s, "POST", "/api/v1/pages/reveal", "fake-read", []byte(body)); w.Code != 400 {
			t.Fatalf("%s: %d %s", body, w.Code, w.Body.String())
		}
	}
	if w := apiRequest(s, "POST", "/api/v1/pages/reveal", "fake-read", []byte(`{"hash":"#/boards/main","nonce":"a5f0"}`)); w.Code != 200 {
		t.Fatalf("reveal: %d %s", w.Code, w.Body.String())
	}
	if frame := receiveFrame(t, here.frames); !strings.Contains(frame, "event: reveal\n") || !strings.Contains(frame, `"nonce":"a5f0"`) {
		t.Fatalf("local page frame %q", frame)
	}
	// The colleague's page gets the next ordinary event, never the reveal.
	if frame := receiveFrame(t, saved.frames); !strings.Contains(frame, "event: reveal\n") {
		t.Fatalf("local saved-token page frame %q", frame)
	}
	if err := s.options.Broker.Publish("alert", map[string]string{"value": "next"}); err != nil {
		t.Fatal(err)
	}
	if frame := receiveFrame(t, colleague.frames); !strings.Contains(frame, "event: alert\n") {
		t.Fatalf("remote page frame %q", frame)
	}
}

func TestRevealBoardOpensOnceUntilConnectedAndReopensAfterClose(t *testing.T) {
	b := NewBroker()
	now := time.Unix(100, 0)
	open := func(hash string, want bool) {
		t.Helper()
		reused, err := b.RevealBoard(RevealInput{Hash: hash, Nonce: "a5f0"}, now)
		if err != nil || reused != want {
			t.Fatalf("reveal %s: reused=%t err=%v", hash, reused, err)
		}
	}
	start, stop := b.subscribe(false, now)
	defer stop()
	open("#/", false)
	open("#/alerts", true)
	open("#/settings", true)
	board, closeBoard := b.subscribe(true, now)
	check := func(hash string) {
		t.Helper()
		select {
		case event := <-board:
			if !strings.Contains(string(event.Data), hash) {
				t.Fatalf("wrong route: %s", event.Data)
			}
		default:
			t.Fatal("board did not receive route")
		}
	}
	check("#/settings")
	open("#/boards/main", true)
	check("#/boards/main")
	if len(start) != 0 {
		t.Fatal("launcher took the board request")
	}
	closeBoard()
	open("#/alerts", false)
	now = now.Add(time.Minute)
	open("#/settings", false)
}

func TestGuestStreamSendsWellFormedRefreshFrames(t *testing.T) {
	s := serverFixture(t, func(opts *ServerOptions) {
		opts.StreamClock = fakeStreamClock{&fakeStreamTicker{ticks: make(chan time.Time, 1)}}
		opts.Auth.tokens = TokenLookupFunc(func(context.Context, [32]byte) (Principal, bool, error) {
			return Principal{Name: "lan-visitor", Scope: ScopeRead, Guest: true}, true, nil
		})
	})
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	r := httptest.NewRequest("GET", "http://127.0.0.1:7444/api/v1/stream", nil).WithContext(ctx)
	r.Header.Set("Authorization", "Bearer fake-read")
	w := &streamWriter{headers: http.Header{}, frames: make(chan string, 10)}
	go s.ServeHTTP(w, r)
	receiveFrame(t, w.frames)
	if err := s.options.Broker.Publish("cloudSync", map[string]string{"device": "secret"}); err != nil {
		t.Fatal(err)
	}
	if frame := receiveFrame(t, w.frames); frame != "event: refresh\ndata: {}\n\n" {
		t.Fatalf("guest frame %q", frame)
	}
}

type countingMarshaler struct {
	calls *atomic.Int64
}

func (c countingMarshaler) MarshalJSON() ([]byte, error) {
	c.calls.Add(1)
	return []byte(`{"ok":true}`), nil
}

func TestGuestStreamSkipsSamplesAndCoalescesRefreshBurst(t *testing.T) {
	prev := guestRefreshCoalesce
	guestRefreshCoalesce = 40 * time.Millisecond
	t.Cleanup(func() { guestRefreshCoalesce = prev })

	s := serverFixture(t, func(opts *ServerOptions) {
		opts.StreamClock = fakeStreamClock{&fakeStreamTicker{ticks: make(chan time.Time, 1)}}
		opts.Auth.tokens = TokenLookupFunc(func(context.Context, [32]byte) (Principal, bool, error) {
			return Principal{Name: "lan-visitor", Scope: ScopeRead, Guest: true}, true, nil
		})
	})
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	r := httptest.NewRequest("GET", "http://127.0.0.1:7444/api/v1/stream", nil).WithContext(ctx)
	r.Header.Set("Authorization", "Bearer fake-read")
	w := &streamWriter{headers: http.Header{}, frames: make(chan string, 16)}
	go s.ServeHTTP(w, r)
	receiveFrame(t, w.frames)

	// Guest skips sample, ruleErrors, and cardAction with zero marshaling.
	var marshals atomic.Int64
	for _, skipped := range []string{"sample", "ruleErrors", "cardAction"} {
		if err := s.options.Broker.Publish(skipped, countingMarshaler{calls: &marshals}); err != nil {
			t.Fatal(err)
		}
	}
	if marshals.Load() != 0 {
		t.Fatalf("guest-only stream marshaled %d skipped events", marshals.Load())
	}
	select {
	case frame := <-w.frames:
		t.Fatalf("guest unexpectedly received frame for skipped events: %q", frame)
	case <-time.After(80 * time.Millisecond):
	}

	// Burst of allowed invalidation events coalesces into a single refresh frame.
	for _, kind := range []string{"target", "alert", "pause", "dashboard", "cloudSync", "target", "alert"} {
		if err := s.options.Broker.Publish(kind, map[string]string{"k": kind}); err != nil {
			t.Fatal(err)
		}
	}
	if frame := receiveFrame(t, w.frames); frame != "event: refresh\ndata: {}\n\n" {
		t.Fatalf("coalesced guest frame = %q", frame)
	}
	select {
	case extra := <-w.frames:
		t.Fatalf("burst emitted extra refresh frame: %q", extra)
	case <-time.After(80 * time.Millisecond):
	}
}

func TestStreamSamplesOptOutSkipsSampleMarshaling(t *testing.T) {
	s := serverFixture(t, func(opts *ServerOptions) {
		opts.StreamClock = fakeStreamClock{&fakeStreamTicker{ticks: make(chan time.Time, 1)}}
	})
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	r := httptest.NewRequest("GET", "http://127.0.0.1:7444/api/v1/stream?samples=0", nil).WithContext(ctx)
	r.Header.Set("Authorization", "Bearer fake-read")
	w := &streamWriter{headers: http.Header{}, frames: make(chan string, 10)}
	go s.ServeHTTP(w, r)
	receiveFrame(t, w.frames)

	var marshals atomic.Int64
	if err := s.options.Broker.Publish("sample", countingMarshaler{calls: &marshals}); err != nil {
		t.Fatal(err)
	}
	if marshals.Load() != 0 {
		t.Fatalf("expected 0 sample marshals when samples=0, got %d", marshals.Load())
	}
	if err := s.options.Broker.Publish("target", json.RawMessage(`{"id":"web"}`)); err != nil {
		t.Fatal(err)
	}
	frame := receiveFrame(t, w.frames)
	if !strings.Contains(frame, "event: target\n") || !strings.Contains(frame, `{"id":"web"}`) {
		t.Fatalf("target frame with RawMessage: %q", frame)
	}
}

func TestStreamLANFullFastAuthRevokesImmediately(t *testing.T) {
	at := time.Unix(2000, 0)
	now := func() time.Time { return at }
	db := testLANKeyDB(t, now)
	ticker := &fakeStreamTicker{ticks: make(chan time.Time, 1)}
	s := serverFixture(t, func(opts *ServerOptions) {
		opts.StreamClock = fakeStreamClock{ticker}
		opts.Auth.lanKeys = db
		opts.Auth.now = now
		opts.Now = now
	})
	s.options.Auth.SetLANWeb(true)
	digest := TokenHash("lan-secret-key")
	if err := db.SetLANWebKey(context.Background(), store.LANWebKey{Hash: digest[:], ExpiresAt: at.Add(time.Minute).UnixMilli()}); err != nil {
		t.Fatal(err)
	}
	const peer = "192.168.1.3:5555"
	unlockReq := httptest.NewRequest("POST", "http://100.64.0.4:7444/api/v1/lan/unlock", strings.NewReader(`{"key":"lan-secret-key"}`))
	unlockReq.RemoteAddr = peer
	unlockReq.Header.Set("Authorization", "Bearer "+s.options.Auth.guest.Value)
	unlockRec := httptest.NewRecorder()
	s.ServeHTTP(unlockRec, unlockReq)
	if unlockRec.Code != 200 {
		t.Fatalf("unlock failed: %d %s", unlockRec.Code, unlockRec.Body.String())
	}
	var session SessionResult
	if err := json.Unmarshal(unlockRec.Body.Bytes(), &session); err != nil {
		t.Fatal(err)
	}

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	r := httptest.NewRequest("GET", "http://100.64.0.4:7444/api/v1/stream", nil).WithContext(ctx)
	r.RemoteAddr = peer
	r.Header.Set("Authorization", "Bearer "+session.Token)
	w := &streamWriter{headers: http.Header{}, frames: make(chan string, 10)}
	done := make(chan struct{})
	go func() { defer close(done); s.ServeHTTP(w, r) }()
	receiveFrame(t, w.frames)

	// Event delivered while key is active using fast generation check.
	if err := s.options.Broker.Publish("alert", map[string]string{"id": "a1"}); err != nil {
		t.Fatal(err)
	}
	if frame := receiveFrame(t, w.frames); !strings.Contains(frame, "event: alert\n") {
		t.Fatalf("expected alert frame, got %q", frame)
	}

	// Revoking LAN key bumps generation and disconnects the LANFull stream on the very next event.
	revokeReq := httptest.NewRequest("DELETE", "http://localhost:7444/api/v1/lan/access-key", nil)
	revokeReq.RemoteAddr = "127.0.0.1:5555"
	revokeReq.Header.Set("Authorization", "Bearer fake-admin")
	revokeRec := httptest.NewRecorder()
	s.ServeHTTP(revokeRec, revokeReq)
	if revokeRec.Code != 200 {
		t.Fatalf("revoke failed: %d", revokeRec.Code)
	}
	if err := s.options.Broker.Publish("alert", map[string]string{"id": "a2"}); err != nil {
		t.Fatal(err)
	}
	select {
	case <-done:
	case <-time.After(time.Second):
		t.Fatal("revoked LANFull stream did not terminate on next event")
	}
}
