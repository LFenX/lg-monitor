// Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor

package api

import (
	"compress/gzip"
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestAssistantRunManagerRecoversFromPanicAndFinishesRun(t *testing.T) {
	mgr := newAssistantRunManager(time.Now, nil)
	run, err := mgr.Start(Principal{Name: "owner", Scope: ScopeAdmin, Local: true}, true, "dev-1", "panic test", func(context.Context, func(string, any) error) error {
		panic("boom")
	})
	if err != nil {
		t.Fatalf("Start failed: %v", err)
	}
	wake, unsub := run.subscribe()
	defer unsub()

	deadline := time.After(2 * time.Second)
	for {
		events, done := run.readAfter(0)
		if done {
			sawError := false
			for _, ev := range events {
				if ev.Event == "error" {
					sawError = true
				}
			}
			if !sawError {
				t.Fatalf("expected error event after panic, got %d events", len(events))
			}
			return
		}
		select {
		case <-wake:
		case <-deadline:
			t.Fatal("timed out waiting for panicked detached run to finish")
		}
	}
}

func TestWriteJSONForRequestCompressesLargePostResponses(t *testing.T) {
	req := httptest.NewRequest(http.MethodPost, "http://127.0.0.1/api/v1/query", nil)
	req.Header.Set("Accept-Encoding", "gzip")
	rec := httptest.NewRecorder()
	payload := map[string]any{"rows": strings.Repeat("lgmon-telemetry-row-", 120)}

	writeJSONForRequest(rec, req, http.StatusOK, payload)
	if rec.Code != http.StatusOK || rec.Header().Get("Content-Encoding") != "gzip" {
		t.Fatalf("expected gzipped POST response, code=%d enc=%q", rec.Code, rec.Header().Get("Content-Encoding"))
	}
	if !strings.Contains(rec.Header().Get("Vary"), "Accept-Encoding") {
		t.Fatalf("expected Vary: Accept-Encoding, got %q", rec.Header().Get("Vary"))
	}
	zr, err := gzip.NewReader(rec.Body)
	if err != nil {
		t.Fatalf("invalid gzip body: %v", err)
	}
	raw, err := io.ReadAll(zr)
	_ = zr.Close()
	if err != nil || !strings.Contains(string(raw), "lgmon-telemetry-row-") {
		t.Fatalf("decompressed mismatch: err=%v len=%d", err, len(raw))
	}
}

func TestAssistantRunSteerEmitsSteeredEvent(t *testing.T) {
	mgr := newAssistantRunManager(time.Now, nil)
	defer mgr.Close()

	steererReady := make(chan struct{})
	releaseRun := make(chan struct{})
	gotText := make(chan string, 1)

	run, err := mgr.Start(Principal{Name: "owner", Scope: ScopeAdmin, Local: true}, true, "", "initial prompt", func(ctx context.Context, emit func(string, any) error) error {
		RegisterRunSteerer(ctx, func(_ context.Context, text string) error {
			gotText <- text
			return nil
		})
		close(steererReady)
		<-releaseRun
		return nil
	})
	if err != nil {
		t.Fatalf("Start failed: %v", err)
	}
	<-steererReady

	if err := run.Steer(context.Background(), "顺便看下 5432 端口"); err != nil {
		t.Fatalf("Steer failed: %v", err)
	}
	select {
	case text := <-gotText:
		if text != "顺便看下 5432 端口" {
			t.Fatalf("unexpected steer text %q", text)
		}
	case <-time.After(time.Second):
		t.Fatal("timed out waiting for steerer callback")
	}

	events, done := run.readAfter(0)
	if done {
		t.Fatal("run should still be active after steer")
	}
	sawSteered := false
	for _, ev := range events {
		if ev.Event == "steered" && strings.Contains(string(ev.Data), "顺便看下 5432 端口") {
			sawSteered = true
		}
	}
	if !sawSteered {
		t.Fatalf("expected steered SSE event in run log, got %d events", len(events))
	}

	close(releaseRun)
	deadline := time.After(2 * time.Second)
	for {
		if _, isDone := run.readAfter(0); isDone {
			break
		}
		select {
		case <-deadline:
			t.Fatal("timed out waiting for run to complete")
		case <-time.After(10 * time.Millisecond):
		}
	}
	if err := run.Steer(context.Background(), "too late"); err == nil {
		t.Fatal("expected error steering a finished run")
	}
}

func TestAssistantQuestionEndpointValidationAndDelivery(t *testing.T) {
	s := serverFixture(t, nil)
	toolbox, err := s.LocalAssistantToolbox()
	if err != nil {
		t.Fatalf("LocalAssistantToolbox: %v", err)
	}
	qer, ok := toolbox.(AssistantQuestioner)
	if !ok {
		t.Fatal("LocalAssistantToolbox must implement AssistantQuestioner")
	}

	id, expiresAt, wait := qer.Question()
	if id == "" || expiresAt <= 0 {
		t.Fatalf("invalid question registration: id=%q expiresAt=%d", id, expiresAt)
	}
	done := make(chan AssistantQuestionResult, 1)
	go func() {
		done <- wait(context.Background())
	}()

	// Empty answers without cancel must return 400.
	w := apiRequest(s, "POST", "/api/v1/assistant/question", "fake-read", []byte(`{"id":"`+id+`","answers":{"q1":["   "]}}`))
	if w.Code != 400 {
		t.Fatalf("expected 400 for empty answers, got %d body=%s", w.Code, w.Body.String())
	}

	// Valid answer delivers immediately and wakes the waiter.
	w = apiRequest(s, "POST", "/api/v1/assistant/question", "fake-read", []byte(`{"id":"`+id+`","answers":{"q1":["  Docker  ","Auto-restart"]}}`))
	if w.Code != 200 {
		t.Fatalf("expected 200 for valid answer, got %d body=%s", w.Code, w.Body.String())
	}
	select {
	case res := <-done:
		if res.Cancelled || res.TimedOut {
			t.Fatalf("unexpected cancelled/timedOut result: %+v", res)
		}
		if len(res.Answers["q1"]) != 2 || res.Answers["q1"][0] != "Docker" || res.Answers["q1"][1] != "Auto-restart" {
			t.Fatalf("unexpected delivered answers: %+v", res.Answers)
		}
	case <-time.After(time.Second):
		t.Fatal("timed out waiting for question result")
	}

	// Duplicate submission gets 404/409.
	w = apiRequest(s, "POST", "/api/v1/assistant/question", "fake-read", []byte(`{"id":"`+id+`","answers":{"q1":["Docker"]}}`))
	if w.Code != 404 && w.Code != 409 {
		t.Fatalf("expected 404/409 for duplicate answer, got %d", w.Code)
	}

	// Cancel/skip path works cleanly without requiring answers.
	id2, _, wait2 := qer.Question()
	done2 := make(chan AssistantQuestionResult, 1)
	go func() { done2 <- wait2(context.Background()) }()
	w = apiRequest(s, "POST", "/api/v1/assistant/question", "fake-read", []byte(`{"id":"`+id2+`","cancel":true}`))
	if w.Code != 200 {
		t.Fatalf("expected 200 for cancel, got %d body=%s", w.Code, w.Body.String())
	}
	select {
	case res := <-done2:
		if !res.Cancelled {
			t.Fatalf("expected Cancelled=true, got %+v", res)
		}
	case <-time.After(time.Second):
		t.Fatal("timed out waiting for cancelled question result")
	}
}
