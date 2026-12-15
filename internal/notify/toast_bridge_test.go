// Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor

package notify

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestAndroidToastPlatformDeliversStructuredJSON(t *testing.T) {
	var gotSecret string
	var gotMsg androidToastMessage
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotSecret = r.Header.Get("X-Lgmon-Android-Secret")
		if err := json.NewDecoder(r.Body).Decode(&gotMsg); err != nil {
			http.Error(w, err.Error(), http.StatusBadRequest)
			return
		}
		w.WriteHeader(http.StatusNoContent)
	}))
	defer srv.Close()

	t.Setenv("LGMON_ANDROID_NOTIFY_URL", srv.URL+"/notify")
	t.Setenv("LGMON_ANDROID_NOTIFY_SECRET", "s3cret-token")

	client := NewToastClient(ToastOptions{Platform: newAndroidToastPlatform()})
	res, err := client.Show(context.Background(), Toast{
		Title:     "订单接口异常",
		Lines:     []string{"端口 3001 无监听", "已持续 15 秒"},
		Tone:      "critical",
		Tag:       "alert-123",
		Group:     "lgmon-alerts",
		LaunchURL: "http://127.0.0.1:7444/#/alerts/alert-123/diagnostics",
	})
	if err != nil {
		t.Fatalf("Show failed: %v", err)
	}
	if res.Skipped {
		t.Fatalf("expected non-skipped delivery, got reason=%q", res.Reason)
	}
	if gotSecret != "s3cret-token" {
		t.Fatalf("secret=%q, want s3cret-token", gotSecret)
	}
	if gotMsg.Title != "订单接口异常" || gotMsg.Tone != "critical" || gotMsg.Tag != "alert-123" || len(gotMsg.Lines) != 2 {
		t.Fatalf("unexpected message: %+v", gotMsg)
	}
	if gotMsg.LaunchURL != "http://127.0.0.1:7444/#/alerts/alert-123/diagnostics" {
		t.Fatalf("unexpected launchUrl: %q", gotMsg.LaunchURL)
	}
}

func TestAndroidToastPlatformRejectsNonLoopbackURL(t *testing.T) {
	t.Setenv("LGMON_ANDROID_NOTIFY_URL", "https://example.com/notify")
	client := NewToastClient(ToastOptions{Platform: newAndroidToastPlatform()})
	if _, err := client.Show(context.Background(), Toast{Title: "测试"}); err == nil {
		t.Fatal("expected error for non-loopback notify URL")
	}
}
