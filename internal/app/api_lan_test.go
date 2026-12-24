// Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor

package app

import (
	"context"
	"crypto/tls"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/LFenX/lg-monitor/internal/api"
	"github.com/LFenX/lg-monitor/internal/cloud"
	"github.com/LFenX/lg-monitor/internal/config"
	"github.com/LFenX/lg-monitor/internal/store"
	"github.com/LFenX/lg-monitor/internal/transport"
)

type countingCloudBoards struct {
	devices         []cloud.DeviceSummary
	boards          map[string]cloud.SyncedBoardView
	devicesCalls    atomic.Int32
	deviceBoardCall atomic.Int32
}

func (c *countingCloudBoards) Devices() []cloud.DeviceSummary {
	c.devicesCalls.Add(1)
	return c.devices
}

func (c *countingCloudBoards) DeviceBoard(deviceID, boardID string) (cloud.SyncedBoardView, error) {
	c.deviceBoardCall.Add(1)
	return c.boards[deviceID+":"+boardID], nil
}

func TestAppendLANDeviceBoardsAvoidsQuadraticDeviceBoardCalls(t *testing.T) {
	const boardCount = 5
	boards := make([]api.BoardInfo, boardCount)
	shared := make([]string, boardCount)
	views := make(map[string]cloud.SyncedBoardView, boardCount)
	for i := 0; i < boardCount; i++ {
		id := "b" + string(rune('1'+i))
		boards[i] = api.BoardInfo{ID: id, Name: "Board " + id}
		shared[i] = id
		views["dev-remote:"+id] = cloud.SyncedBoardView{
			DeviceID:   "dev-remote",
			DeviceName: "Remote PC",
			Board: api.BoardView{
				BoardInfo: api.BoardInfo{ID: id, Name: "Board " + id},
				Items:     []api.Monitor{{ID: "svc-" + id, Name: "Service " + id, State: "up"}},
			},
		}
	}
	mgr := &countingCloudBoards{
		devices: []cloud.DeviceSummary{{ID: "dev-remote", Name: "Remote PC", Boards: boards}},
		boards:  views,
	}
	cfg := &config.Config{
		Settings: config.Settings{
			LAN: config.LANSettings{
				WebDeviceBoards: map[string][]string{"dev-remote": shared},
			},
		},
	}

	got := appendLANDeviceBoards(nil, mgr, cfg, mgr.devices)
	if len(got) != boardCount {
		t.Fatalf("got %d boards, want %d", len(got), boardCount)
	}
	if calls := mgr.deviceBoardCall.Load(); calls != boardCount {
		t.Fatalf("DeviceBoard called %d times, want O(B)=%d (not O(B^2))", calls, boardCount)
	}
	if devCalls := mgr.devicesCalls.Load(); devCalls != 0 {
		t.Fatalf("Devices() called %d extra times inside appendLANDeviceBoards, want 0", devCalls)
	}
}

func TestPeerTargetsDeduplicatesAndResolvesInParallel(t *testing.T) {
	orig := lookupPeerIPs
	t.Cleanup(func() { lookupPeerIPs = orig })

	var (
		mu       sync.Mutex
		calls    = map[string]int{}
		inFlight atomic.Int32
		maxConc  atomic.Int32
	)
	lookupPeerIPs = func(ctx context.Context, host string) ([]netip.Addr, error) {
		cur := inFlight.Add(1)
		for {
			prev := maxConc.Load()
			if cur <= prev || maxConc.CompareAndSwap(prev, cur) {
				break
			}
		}
		defer inFlight.Add(-1)

		mu.Lock()
		calls[host]++
		mu.Unlock()
		time.Sleep(40 * time.Millisecond)
		switch host {
		case "alpha.local":
			return []netip.Addr{netip.MustParseAddr("192.168.1.10")}, nil
		case "beta.local":
			return []netip.Addr{netip.MustParseAddr("192.168.1.11")}, nil
		case "gamma.local":
			return []netip.Addr{netip.MustParseAddr("192.168.1.12")}, nil
		case "delta.local":
			return []netip.Addr{netip.MustParseAddr("192.168.1.13")}, nil
		}
		return nil, nil
	}

	hosts := []string{
		"192.168.1.5",
		"alpha.local",
		"ALPHA.LOCAL",
		"beta.local",
		"gamma.local",
		"delta.local",
		"beta.local:7445",
	}
	addrs := peerTargets(context.Background(), hosts, 7446)
	if len(addrs) != 5 {
		t.Fatalf("got %d addresses (%v), want 5", len(addrs), addrs)
	}
	if len(calls) != 4 {
		t.Fatalf("expected 4 deduplicated DNS lookups, got %v", calls)
	}
	for host, n := range calls {
		if n != 1 {
			t.Fatalf("host %q looked up %d times, want 1", host, n)
		}
	}
	if maxConc.Load() < 2 {
		t.Fatalf("expected parallel DNS resolution, max concurrency=%d", maxConc.Load())
	}
}

type parallelModelConnector struct {
	transport.TeamConnector
	fastAddr   string
	slowCancel atomic.Int32
	calls      atomic.Int32
}

func (c *parallelModelConnector) Exchange(ctx context.Context, address, path string, _ *tls.Config, _ any, output any) error {
	c.calls.Add(1)
	if address == c.fastAddr {
		time.Sleep(15 * time.Millisecond)
		if offer, ok := output.(*transport.ModelOffer); ok {
			*offer = transport.ModelOffer{Model: "deepseek-chat", OwnerName: "Fast Owner"}
		}
		return nil
	}
	<-ctx.Done()
	c.slowCancel.Add(1)
	return ctx.Err()
}

type stubSharedModelRepo struct {
	TeamRepository
	lanRepository
	outgoing []store.LANOutgoing
	joined   map[string]store.JoinedTeam
}

func (r *stubSharedModelRepo) LANOutgoing(context.Context) ([]store.LANOutgoing, error) {
	return r.outgoing, nil
}
func (r *stubSharedModelRepo) JoinedTeam(_ context.Context, id string) (store.JoinedTeam, error) {
	return r.joined[id], nil
}

func TestSharedModelSingleflightAndCancelOnFirstOffer(t *testing.T) {
	owner := newTeamFixture(t)
	now := time.UnixMilli(1795350000000)

	// Pre-populate cached identities so no real cert load is needed.
	repo := &stubSharedModelRepo{
		TeamRepository: owner.f.authDB,
		lanRepository:  owner.f.authDB,
		outgoing: []store.LANOutgoing{
			{ID: "o1", Status: store.LANApproved, JoinedID: "j1", Fingerprint: "FP1", Address: "https://127.0.0.1:10001"},
			{ID: "o2", Status: store.LANApproved, JoinedID: "j2", Fingerprint: "FP2", Address: "https://127.0.0.1:10002"},
			{ID: "o3", Status: store.LANApproved, JoinedID: "j3", Fingerprint: "FP3", Address: "https://127.0.0.1:10003"},
		},
	}
	conn := &parallelModelConnector{fastAddr: "https://127.0.0.1:10002"}
	mgr, err := NewTeamManager(TeamOptions{
		Config:     owner.f.manager,
		Repository: repo,
		Authority:  owner.authority,
		Queries:    owner.f.view,
		Keys:       owner.keys,
		Connector:  conn,
		Now:        func() time.Time { return now },
	})
	if err != nil {
		t.Fatal(err)
	}
	mgr.lan.identities = map[string]remoteIdentity{
		"j1": {at: now, config: &tls.Config{}},
		"j2": {at: now, config: &tls.Config{}},
		"j3": {at: now, config: &tls.Config{}},
	}

	var wg sync.WaitGroup
	results := make([]*SharedModel, 4)
	errs := make([]error, 4)
	for i := range results {
		wg.Add(1)
		go func(idx int) {
			defer wg.Done()
			results[idx], errs[idx] = mgr.SharedModel(context.Background())
		}(i)
	}
	wg.Wait()
	for i, err := range errs {
		if err != nil || results[i] == nil || results[i].Model != "deepseek-chat" || results[i].Address != conn.fastAddr {
			t.Fatalf("caller %d got model=%+v err=%v", i, results[i], err)
		}
	}
	if conn.calls.Load() > 3 {
		t.Fatalf("singleflight should coalesce 4 callers into <=3 peer probes, got %d", conn.calls.Load())
	}
	if conn.slowCancel.Load() < 1 {
		t.Fatalf("expected slow peers canceled once fast offer returned, canceled=%d", conn.slowCancel.Load())
	}
}

type countingTeamRepo struct {
	TeamRepository
	teamCalls atomic.Int32
}

func (r *countingTeamRepo) Team(ctx context.Context, id string) (store.Team, error) {
	r.teamCalls.Add(1)
	return r.TeamRepository.Team(ctx, id)
}

func TestTeamExportsWeakETagAndTeamCache(t *testing.T) {
	// 1. Verify wrapTeamHTTP emits weak ETag and answers If-None-Match with 304 Not Modified.
	h := wrapTeamHTTP(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		writeTeam(w, 200, map[string]string{"ok": "yes"})
	}))
	r1 := httptest.NewRequest(http.MethodGet, "https://127.0.0.1:7445/team/v1/shares", nil)
	r1.Header.Set("Accept-Encoding", "gzip")
	w1 := httptest.NewRecorder()
	h.ServeHTTP(w1, r1)
	etag := w1.Header().Get("ETag")
	if w1.Code != 200 || etag == "" {
		t.Fatalf("first GET status=%d etag=%q", w1.Code, etag)
	}
	r2 := httptest.NewRequest(http.MethodGet, "https://127.0.0.1:7445/team/v1/shares", nil)
	r2.Header.Set("If-None-Match", etag)
	w2 := httptest.NewRecorder()
	h.ServeHTTP(w2, r2)
	if w2.Code != http.StatusNotModified || w2.Body.Len() != 0 {
		t.Fatalf("second GET with matching ETag: status=%d bodyLen=%d", w2.Code, w2.Body.Len())
	}

	// 2. Verify listing multiple shares queries Repository.Team only once per request loop.
	owner := newTeamFixture(t)
	loadAPIDashboard(t, owner.f, teamDashboard)
	team := createFixtureTeam(t, owner)
	for i := 0; i < 4; i++ {
		body, _ := json.Marshal(api.ShareInput{TeamID: team.ID, DashboardID: "overview", Panels: []string{"hosts"}})
		owner.f.request(t, "POST", "/api/v1/shares", "admin", string(body), 200)
	}
	counting := &countingTeamRepo{TeamRepository: owner.manager.options.Repository}
	owner.manager.options.Repository = counting

	req := httptest.NewRequest(http.MethodGet, "https://127.0.0.1:7445/team/v1/shares", nil)
	val, _, _, err := owner.manager.memberValue(context.Background(), req, store.TeamMember{ID: "member-1", TeamID: team.ID})
	if err != nil {
		t.Fatalf("memberValue: %v", err)
	}
	list := val.([]api.SharedDashboard)
	if len(list) != 4 {
		t.Fatalf("got %d shares, want 4", len(list))
	}
	if calls := counting.teamCalls.Load(); calls != 1 {
		t.Fatalf("Repository.Team called %d times for 4 shares, want 1", calls)
	}
}

type recordingTLSConnector struct {
	mu      sync.Mutex
	configs []*tls.Config
}

func (c *recordingTLSConnector) Exchange(_ context.Context, _, _ string, cfg *tls.Config, _ any, output any) error {
	c.mu.Lock()
	c.configs = append(c.configs, cfg)
	c.mu.Unlock()
	if list, ok := output.(*[]api.SharedDashboard); ok {
		*list = []api.SharedDashboard{}
	}
	return nil
}

func TestReadJoinedReusesTLSIdentityAndEvictsOnLeave(t *testing.T) {
	owner, member := newTeamFixture(t), newTeamFixture(t)
	team := createFixtureTeam(t, owner)
	joined := joinFixtureTeam(t, owner, member, inviteFixtureMember(t, owner, team))

	rec := &recordingTLSConnector{}
	member.manager.options.Connector = rec

	for i := 0; i < 3; i++ {
		if _, err := member.manager.readJoined(context.Background(), api.ListJoinedShares, api.Request{Params: map[string]string{"id": joined.ID}}); err != nil {
			t.Fatalf("readJoined %d: %v", i, err)
		}
	}
	if len(rec.configs) != 3 {
		t.Fatalf("expected 3 Exchange calls, got %d", len(rec.configs))
	}
	if rec.configs[0] == nil || rec.configs[0] != rec.configs[1] || rec.configs[1] != rec.configs[2] {
		t.Fatalf("readJoined did not reuse cached *tls.Config pointer across requests (would miss teamPool)")
	}

	// LeaveTeam evicts cached identity.
	if _, err := member.manager.Execute(context.Background(), api.LeaveTeam, api.Request{Params: map[string]string{"id": joined.ID}}); err != nil {
		t.Fatalf("LeaveTeam: %v", err)
	}
	member.manager.lan.mu.Lock()
	_, stillCached := member.manager.lan.identities[joined.ID]
	member.manager.lan.mu.Unlock()
	if stillCached {
		t.Fatal("LeaveTeam did not evict cached remote TLS identity")
	}
}
