// Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor

package app

import (
	"bufio"
	"bytes"
	"context"
	"errors"
	"io"
	"log/slog"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"testing/fstest"
	"time"

	"github.com/LFenX/lg-monitor/internal/api"
	"github.com/LFenX/lg-monitor/internal/config"
)

type fakeHTTPListener struct {
	closed  chan struct{}
	failure chan error
	once    sync.Once
	address net.Addr
}

func (l *fakeHTTPListener) Accept() (net.Conn, error) {
	select {
	case <-l.closed:
		return nil, net.ErrClosed
	case err := <-l.failure:
		return nil, err
	}
}
func (l *fakeHTTPListener) Close() error   { l.once.Do(func() { close(l.closed) }); return nil }
func (l *fakeHTTPListener) Addr() net.Addr { return l.address }

type httpListenCall struct {
	address  string
	listener *fakeHTTPListener
	err      error
}
type fakeHTTPNetwork struct {
	mu        sync.Mutex
	failure   error
	calls     chan httpListenCall
	listeners []*fakeHTTPListener
}

func (n *fakeHTTPNetwork) Listen(_ context.Context, address string) (net.Listener, error) {
	n.mu.Lock()
	defer n.mu.Unlock()
	if n.failure != nil {
		n.calls <- httpListenCall{address: address, err: n.failure}
		return nil, n.failure
	}
	listener := &fakeHTTPListener{closed: make(chan struct{}), failure: make(chan error, 1), address: &net.TCPAddr{IP: net.ParseIP("127.0.0.1"), Port: 30000 + len(n.listeners)}}
	n.listeners = append(n.listeners, listener)
	n.calls <- httpListenCall{address: address, listener: listener}
	return listener, nil
}
func (n *fakeHTTPNetwork) Addresses(context.Context) ([]string, error) {
	return []string{"100.64.0.4"}, nil
}
func (n *fakeHTTPNetwork) fail(err error) { n.mu.Lock(); n.failure = err; n.mu.Unlock() }

func httpNodeFixture(t *testing.T) (*HTTPNode, *fakeHTTPNetwork, *config.Manager, <-chan string) {
	t.Helper()
	logger := slog.New(slog.NewTextHandler(io.Discard, nil))
	manager, err := config.NewManager(config.FSLoader{FS: fstest.MapFS{}}, logger)
	if err != nil {
		t.Fatal(err)
	}
	network := &fakeHTTPNetwork{calls: make(chan httpListenCall, 20)}
	ready := make(chan string, 10)
	broker := api.NewBroker()
	t.Cleanup(broker.Close)
	actions := map[api.Operation]api.Action{}
	for _, route := range api.Routes() {
		actions[route.ID] = func(context.Context, api.Request) (any, error) {
			return api.Confirmation{OK: true, Message: "完成"}, nil
		}
	}
	node, err := NewHTTPNode(context.Background(), HTTPNodeOptions{Config: manager, Network: network, Actions: actions, Broker: broker, Now: time.Now, Logger: logger, Entropy: bytes.NewReader(make([]byte, 32)), Ready: func(address string) { ready <- address }, Tokens: api.TokenLookupFunc(func(context.Context, [32]byte) (api.Principal, bool, error) {
		return api.Principal{Name: "fake", Scope: api.ScopeRead}, true, nil
	})})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		node.Close()
		if err := node.Wait(); err != nil {
			t.Error(err)
		}
	})
	return node, network, manager, ready
}

func TestHTTPListenerReloadKeepsOldListenerUntilReplacementIsReady(t *testing.T) {
	node, network, manager, ready := httpNodeFixture(t)
	first := receiveRuntime(t, network.calls)
	if first.address != "127.0.0.1:7444" {
		t.Fatal("default HTTP listener differs")
	}
	receiveRuntime(t, ready)
	local := httptest.NewRequest("GET", "http://127.0.0.1:7444/", nil)
	local.RemoteAddr = "127.0.0.1:1234"
	value, ok, err := node.LocalSession(local)
	if err != nil || !ok {
		t.Fatal(err)
	}
	cfg := manager.Snapshot()
	cfg.Settings.HTTPListen = "100.64.0.4:7444"
	if err := manager.Apply(cfg); err != nil {
		t.Fatal(err)
	}
	second := receiveRuntime(t, network.calls)
	receiveRuntime(t, ready)
	select {
	case <-first.listener.closed:
	case <-time.After(time.Second):
		t.Fatal("replaced listener was not closed")
	}
	if got, ok, err := node.LocalSession(local); err != nil || !ok || got != value {
		t.Fatal("listener reload rotated the local browser session")
	}
	network.fail(errors.New("fake port in use"))
	cfg.Settings.HTTPListen = "100.64.0.4:7445"
	if err := manager.Apply(cfg); err != nil {
		t.Fatal(err)
	}
	failed := receiveRuntime(t, network.calls)
	if failed.err == nil {
		t.Fatal("failed bind was ignored")
	}
	select {
	case <-second.listener.closed:
		t.Fatal("failed rebind closed the previous listener")
	default:
	}
	network.fail(nil)
	if err := manager.Apply(cfg); err != nil {
		t.Fatal(err)
	}
	third := receiveRuntime(t, network.calls)
	receiveRuntime(t, ready)
	node.Close()
	if err := node.Wait(); err != nil {
		t.Fatal(err)
	}
	for _, listener := range []*fakeHTTPListener{second.listener, third.listener} {
		select {
		case <-listener.closed:
		default:
			t.Fatal("shutdown leaked a listener")
		}
	}
}

func TestHTTPPublicURLReloadUpdatesHostPolicyWithoutRebinding(t *testing.T) {
	node, network, manager, ready := httpNodeFixture(t)
	receiveRuntime(t, network.calls)
	receiveRuntime(t, ready)
	cfg := manager.Snapshot()
	cfg.Settings.PublicBaseURL = "http://new.example.test"
	if err := manager.Apply(cfg); err != nil {
		t.Fatal(err)
	}
	request := httptest.NewRequest("GET", "http://new.example.test/api/v1/collectors", nil)
	deadline := time.NewTimer(time.Second)
	defer deadline.Stop()
	ticker := time.NewTicker(time.Millisecond)
	defer ticker.Stop()
	for node.auth.CheckHost(request) != nil {
		select {
		case <-ticker.C:
		case <-deadline.C:
			t.Fatal("publicBaseUrl did not update Host policy")
		}
	}
	select {
	case call := <-network.calls:
		t.Fatalf("public URL change rebound listener: %+v", call)
	default:
	}
}

func TestHTTPUnexpectedServeFailureIsReportedAndResourcesAreReleased(t *testing.T) {
	logger := slog.New(slog.NewTextHandler(io.Discard, nil))
	manager, err := config.NewManager(config.FSLoader{FS: fstest.MapFS{}}, logger)
	if err != nil {
		t.Fatal(err)
	}
	network := &fakeHTTPNetwork{calls: make(chan httpListenCall, 2)}
	actions := map[api.Operation]api.Action{}
	for _, route := range api.Routes() {
		actions[route.ID] = func(context.Context, api.Request) (any, error) { return nil, nil }
	}
	broker := api.NewBroker()
	defer broker.Close()
	node, err := NewHTTPNode(context.Background(), HTTPNodeOptions{Config: manager, Network: network, Actions: actions, Broker: broker, Now: time.Now, Logger: logger, Entropy: bytes.NewReader(make([]byte, 32)), Tokens: api.TokenLookupFunc(func(context.Context, [32]byte) (api.Principal, bool, error) { return api.Principal{}, false, nil })})
	if err != nil {
		t.Fatal(err)
	}
	defer node.Close()
	call := receiveRuntime(t, network.calls)
	failure := errors.New("fake accept failure")
	call.listener.failure <- failure
	if err := node.Wait(); !errors.Is(err, failure) {
		t.Fatalf("HTTP serve failure lost cause: %v", err)
	}
	select {
	case <-call.listener.closed:
	default:
		t.Fatal("failed HTTP listener leaked")
	}
}

func TestHTTPListenerSamePortRebindDrainsInFlightRequestAndResetsSSE(t *testing.T) {
	// Pick a free ephemeral loopback port so toggling lan.web exercises the real 127.0.0.1 <-> 0.0.0.0 same-port rebind.
	probe, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	port := probe.Addr().(*net.TCPAddr).Port
	_ = probe.Close()
	listenAddr := net.JoinHostPort("127.0.0.1", strconvItoa(port))

	logger := slog.New(slog.NewTextHandler(io.Discard, nil))
	manager, err := config.NewManager(config.FSLoader{FS: fstest.MapFS{
		"settings.yaml": {Data: []byte("httpListen: " + listenAddr + "\n")},
	}}, logger)
	if err != nil {
		t.Fatal(err)
	}
	ready := make(chan string, 10)
	broker := api.NewBroker()
	defer broker.Close()

	rebindStarted := make(chan struct{})
	actions := map[api.Operation]api.Action{}
	for _, route := range api.Routes() {
		actions[route.ID] = func(context.Context, api.Request) (any, error) {
			return api.Confirmation{OK: true, Message: "完成"}, nil
		}
	}
	actions[api.ConfigureLAN] = func(ctx context.Context, _ api.Request) (any, error) {
		cfg := manager.Snapshot()
		cfg.Settings.LAN.Web = true
		if err := manager.Apply(cfg); err != nil {
			return nil, err
		}
		close(rebindStarted)
		// Simulate lanOperation finishing up after Editor.Update notified HTTPNode.run.
		select {
		case <-ctx.Done():
			return nil, ctx.Err()
		case <-time.After(120 * time.Millisecond):
		}
		return api.Confirmation{OK: true, Message: "saved"}, nil
	}

	node, err := NewHTTPNode(context.Background(), HTTPNodeOptions{
		Config:  manager,
		Network: NativeHTTPNetwork{},
		Actions: actions,
		Broker:  broker,
		Now:     time.Now,
		Logger:  logger,
		Entropy: bytes.NewReader(make([]byte, 32)),
		Ready:   func(address string) { ready <- address },
		Tokens: api.TokenLookupFunc(func(context.Context, [32]byte) (api.Principal, bool, error) {
			return api.Principal{Name: "fake-config", Scope: api.ScopeConfig}, true, nil
		}),
	})
	if err != nil {
		t.Fatal(err)
	}
	defer func() {
		node.Close()
		if err := node.Wait(); err != nil {
			t.Error(err)
		}
	}()
	receiveRuntime(t, ready)

	base := "http://" + listenAddr
	client := &http.Client{Timeout: 5 * time.Second}

	// Obtain the live local session token.
	sessReq, _ := http.NewRequest(http.MethodGet, base+"/api/v1/session", nil)
	sessRes, err := client.Do(sessReq)
	if err != nil || sessRes.StatusCode != http.StatusOK {
		t.Fatalf("GET /api/v1/session failed: err=%v res=%v", err, sessRes)
	}
	localReq := httptest.NewRequest("GET", base+"/", nil)
	localReq.RemoteAddr = "127.0.0.1:1234"
	localToken, ok, err := node.LocalSession(localReq)
	_ = sessRes.Body.Close()
	if err != nil || !ok || localToken == "" {
		t.Fatalf("LocalSession failed: ok=%v err=%v", ok, err)
	}

	// Open a live SSE stream that would block http.Server.Shutdown unless Broker.ResetStreams closes it.
	sseClient := &http.Client{}
	sseReq, _ := http.NewRequest(http.MethodGet, base+"/api/v1/stream", nil)
	sseReq.Header.Set("Authorization", "Bearer "+localToken)
	sseRes, err := sseClient.Do(sseReq)
	if err != nil || sseRes.StatusCode != http.StatusOK {
		t.Fatalf("GET /api/v1/stream failed: err=%v res=%v", err, sseRes)
	}
	defer sseRes.Body.Close()
	sseReader := bufio.NewReader(sseRes.Body)
	firstLine, err := sseReader.ReadString('\n')
	if err != nil || !strings.Contains(firstLine, "connected") {
		t.Fatalf("SSE did not connect: line=%q err=%v", firstLine, err)
	}
	sseDone := make(chan string, 1)
	go func() {
		raw, _ := io.ReadAll(sseReader)
		sseDone <- string(raw)
	}()

	// Trigger PUT /api/v1/lan which switches 127.0.0.1:<port> -> 0.0.0.0:<port> while in-flight.
	putReq, _ := http.NewRequest(http.MethodPut, base+"/api/v1/lan", strings.NewReader(`{"web":true}`))
	putReq.Header.Set("Authorization", "Bearer "+localToken)
	putReq.Header.Set("Content-Type", "application/json")
	putRes, err := client.Do(putReq)
	if err != nil {
		t.Fatalf("in-flight PUT /api/v1/lan was interrupted during same-port rebind: %v", err)
	}
	putBody, _ := io.ReadAll(putRes.Body)
	_ = putRes.Body.Close()
	if putRes.StatusCode != http.StatusOK || !strings.Contains(string(putBody), `"ok":true`) {
		t.Fatalf("PUT /api/v1/lan = %d %s, want 200 ok", putRes.StatusCode, string(putBody))
	}

	// Wait for the replacement 0.0.0.0:<port> listener to come ready and verify SSE exited with reset.
	<-rebindStarted
	rebound := receiveRuntime(t, ready)
	if !strings.HasSuffix(rebound, ":"+strconvItoa(port)) {
		t.Fatalf("rebound listener = %q, want port %d", rebound, port)
	}
	select {
	case rest := <-sseDone:
		if !strings.Contains(rest, "event: reset") {
			t.Fatalf("SSE stream closed without reset frame: %q", rest)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("SSE stream did not close on rebind")
	}

	// Verify the same local token still works on the rebound listener.
	checkReq, _ := http.NewRequest(http.MethodGet, base+"/api/v1/collectors", nil)
	checkReq.Header.Set("Authorization", "Bearer "+localToken)
	checkRes, err := client.Do(checkReq)
	if err != nil {
		t.Fatalf("request after rebind failed: %v", err)
	}
	_ = checkRes.Body.Close()
	if checkRes.StatusCode != http.StatusOK {
		t.Fatalf("status after rebind = %d, want 200", checkRes.StatusCode)
	}
}

func strconvItoa(n int) string {
	if n == 0 {
		return "0"
	}
	var digits [20]byte
	i := len(digits)
	for n > 0 {
		i--
		digits[i] = byte('0' + n%10)
		n /= 10
	}
	return string(digits[i:])
}
