// Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor

package app

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"slices"
	"testing"
	"testing/fstest"
	"time"

	"github.com/LFenX/lg-monitor/internal/api"
	"github.com/LFenX/lg-monitor/internal/config"
	"github.com/LFenX/lg-monitor/internal/feishu"
	"github.com/LFenX/lg-monitor/internal/rules"
	"github.com/LFenX/lg-monitor/internal/store"
)

func TestSystemUpdateAndRestartOperations(t *testing.T) {
	ctx := context.Background()
	installerBytes := []byte("FAKE_LGMON_SETUP_BINARY")
	sum := sha256.Sum256(installerBytes)

	feedServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		base := "http://" + r.Host
		switch r.URL.Path {
		case "/latest":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"tag_name": "v0.16.2",
				"body":     "Bug fixes",
				"html_url": base + "/notes",
				"assets": []map[string]any{
					{"name": "lgmon-setup-0.16.2.exe", "browser_download_url": base + "/setup", "size": len(installerBytes)},
					{"name": "SHA256SUMS", "browser_download_url": base + "/sums"},
				},
			})
		case "/sums":
			_, _ = w.Write([]byte(hex.EncodeToString(sum[:]) + "  lgmon-setup-0.16.2.exe\n"))
		case "/setup":
			_, _ = w.Write(installerBytes)
		}
	}))
	t.Cleanup(feedServer.Close)

	home := t.TempDir()
	dbPath := filepath.Join(home, "data", "lgmon.db")
	db, err := store.Open(ctx, store.Options{Path: dbPath, Now: time.Now})
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	view, err := store.OpenViewWithClock(ctx, dbPath, time.Now)
	if err != nil {
		t.Fatal(err)
	}
	defer view.Close()
	manager, err := config.NewManager(config.FSLoader{FS: fstest.MapFS{}}, nil)
	if err != nil {
		t.Fatal(err)
	}
	editor, err := config.NewEditor(&apiDocuments{MapFS: fstest.MapFS{}}, manager)
	if err != nil {
		t.Fatal(err)
	}

	var requests []string
	var launchErr error
	restarted := false
	backend, err := NewAPIBackend(APIBackendOptions{
		Config: manager,
		Editor: editor,
		Read:   view,
		SQL:    view,
		Write:  db,
		Collectors: presenceSourceFunc(func(context.Context) ([]rules.CollectorPresence, error) {
			return nil, nil
		}),
		Secrets:      &apiVault{values: map[string][]byte{}},
		NewClient:    func(config.FeishuApp, []byte) (feishu.Client, error) { return nil, nil },
		Now:          time.Now,
		Version:      "0.16.1",
		Home:         home,
		UpdateFeed:   feedServer.URL + "/latest",
		UpdateClient: feedServer.Client(),
		OpenUpdateWindow: func(_ context.Context, action string) error {
			requests = append(requests, action)
			return launchErr
		},
		Restart: func(context.Context) (string, error) {
			restarted = true
			return "service", nil
		},
	})
	if err != nil {
		t.Fatal(err)
	}

	// 1. Check for updates -> available v0.16.2
	checkBody, _ := json.Marshal(api.SystemUpdateActionInput{Action: "check"})
	if _, err := backend.systemOperation(ctx, api.ActionSystemUpdate, api.Request{Body: checkBody}); err != nil {
		t.Fatalf("check action: %v", err)
	}
	backend.background.Wait()
	st := backend.systemUpdateSnapshot()
	if st.State != "available" || st.Version != "0.16.2" {
		t.Fatalf("after check: %+v", st)
	}

	if len(requests) != 0 {
		t.Fatal("background discovery opened a desktop window")
	}
	for _, action := range []string{"refresh", "download", "apply"} {
		state, err := backend.handleSystemUpdateAction(ctx, action, false, "")
		if err != nil || state.State != "window" {
			t.Fatalf("handoff %s: %+v %v", action, state, err)
		}
	}
	if !slices.Equal(requests, []string{"check", "download", "apply"}) {
		t.Fatalf("window requests %v", requests)
	}
	launchErr = errors.New("no desktop")
	if _, err := backend.handleSystemUpdateAction(ctx, "download", false, ""); err == nil {
		t.Fatal("missing launch error")
	}
	if state := backend.systemUpdateSnapshot(); state.State != "available" {
		t.Fatalf("failed handoff prevented retry: %+v", state)
	}
	guest := api.WithPrincipal(ctx, api.Principal{Guest: true})
	if _, err := backend.systemOperation(guest, api.ActionSystemUpdate, api.Request{Body: []byte(`{"action":"download"}`)}); err == nil || len(requests) != 4 {
		t.Fatal("guest could request a desktop update")
	}

	resAny, err := backend.systemOperation(ctx, api.RestartSystem, api.Request{})
	if err != nil || !restarted || resAny.(api.SystemRestartResult).Mode != "service" {
		t.Fatalf("restart: restarted=%v res=%+v err=%v", restarted, resAny, err)
	}
}

func TestSystemReleasesListAndRollbackAction(t *testing.T) {
	ctx := context.Background()
	v44Bytes := []byte("OLD_SETUP_0_44_1")
	v45Bytes := []byte("NEW_SETUP_0_45_0")
	sum44 := sha256.Sum256(v44Bytes)
	sum45 := sha256.Sum256(v45Bytes)

	feedServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		base := "http://" + r.Host
		switch r.URL.Path {
		case "/releases":
			_ = json.NewEncoder(w).Encode([]map[string]any{
				{
					"tag_name":     "v0.45.0",
					"body":         "Rollback feature",
					"html_url":     base + "/tag/v0.45.0",
					"published_at": "2026-12-20T00:00:00Z",
					"assets": []map[string]any{
						{"name": "lgmon-setup-0.45.0.exe", "browser_download_url": base + "/setup/0.45.0", "size": len(v45Bytes)},
						{"name": "SHA256SUMS", "browser_download_url": base + "/sums/0.45.0"},
					},
				},
				{
					"tag_name":     "v0.44.1",
					"body":         "Pre-rollback release",
					"html_url":     base + "/tag/v0.44.1",
					"published_at": "2026-12-10T00:00:00Z",
					"assets": []map[string]any{
						{"name": "lgmon-setup-0.44.1.exe", "browser_download_url": base + "/setup/0.44.1", "size": len(v44Bytes)},
						{"name": "SHA256SUMS", "browser_download_url": base + "/sums/0.44.1"},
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

	home := t.TempDir()
	dbPath := filepath.Join(home, "data", "lgmon.db")
	db, err := store.Open(ctx, store.Options{Path: dbPath, Now: time.Now})
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	view, err := store.OpenViewWithClock(ctx, dbPath, time.Now)
	if err != nil {
		t.Fatal(err)
	}
	defer view.Close()
	manager, err := config.NewManager(config.FSLoader{FS: fstest.MapFS{}}, nil)
	if err != nil {
		t.Fatal(err)
	}
	editor, err := config.NewEditor(&apiDocuments{MapFS: fstest.MapFS{}}, manager)
	if err != nil {
		t.Fatal(err)
	}

	var windowActions []string
	backend, err := NewAPIBackend(APIBackendOptions{
		Config: manager,
		Editor: editor,
		Read:   view,
		SQL:    view,
		Write:  db,
		Collectors: presenceSourceFunc(func(context.Context) ([]rules.CollectorPresence, error) {
			return nil, nil
		}),
		Secrets:      &apiVault{values: map[string][]byte{}},
		NewClient:    func(config.FeishuApp, []byte) (feishu.Client, error) { return nil, nil },
		Now:          time.Now,
		Version:      "0.45.0",
		Home:         home,
		UpdateFeed:   feedServer.URL + "/releases",
		UpdateClient: feedServer.Client(),
		OpenUpdateWindow: func(_ context.Context, action string) error {
			windowActions = append(windowActions, action)
			return nil
		},
	})
	if err != nil {
		t.Fatal(err)
	}

	listAny, err := backend.systemOperation(ctx, api.ListSystemReleases, api.Request{})
	if err != nil {
		t.Fatalf("ListSystemReleases: %v", err)
	}
	list := listAny.(api.SystemReleasesResult)
	if list.Current != "0.45.0" || list.MinRollbackVersion != "0.45.0" || len(list.Releases) != 2 {
		t.Fatalf("unexpected releases list: %+v", list)
	}
	if !list.Releases[0].Current || !list.Releases[0].Latest || !list.Releases[0].SupportsRollback {
		t.Fatalf("unexpected 0.45.0 metadata: %+v", list.Releases[0])
	}
	if list.Releases[1].Version != "0.44.1" || !list.Releases[1].Older || list.Releases[1].SupportsRollback {
		t.Fatalf("unexpected 0.44.1 metadata: %+v", list.Releases[1])
	}

	// Reject rolling back to the already-running version or an invalid tag.
	if _, err := backend.handleSystemUpdateAction(ctx, "rollback", false, "0.45.0"); err == nil {
		t.Fatal("expected error rolling back to current version")
	}
	if _, err := backend.handleSystemUpdateAction(ctx, "rollback", false, "not-a-version"); err == nil {
		t.Fatal("expected error on invalid version")
	}

	// Valid rollback verifies SHA-256 and dispatches rollback:<version> to desktop window.
	body, _ := json.Marshal(api.SystemUpdateActionInput{Action: "rollback", Version: "0.44.1"})
	resAny, err := backend.systemOperation(ctx, api.ActionSystemUpdate, api.Request{Body: body})
	if err != nil {
		t.Fatalf("rollback action: %v", err)
	}
	res := resAny.(api.SystemUpdateState)
	if res.State != "window" || res.Mode != "rollback" || res.Version != "0.44.1" || res.SHA256 != hex.EncodeToString(sum44[:]) {
		t.Fatalf("unexpected rollback response: %+v", res)
	}
	if !slices.Equal(windowActions, []string{"rollback:0.44.1"}) {
		t.Fatalf("unexpected window actions: %v", windowActions)
	}

	// Guest cannot list releases or trigger rollback.
	guest := api.WithPrincipal(ctx, api.Principal{Guest: true})
	if _, err := backend.systemOperation(guest, api.ListSystemReleases, api.Request{}); err == nil {
		t.Fatal("guest could list releases")
	}
}
