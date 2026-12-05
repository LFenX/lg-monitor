// Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor

package notify

import (
	"bytes"
	"context"
	"encoding/xml"
	"errors"
	"log/slog"
	"strings"
	"testing"
	"time"
)

type fakeToastPlatform struct {
	content []byte
	result  ToastResult
	err     error
	budget  time.Duration
}

func (p *fakeToastPlatform) Deliver(ctx context.Context, content []byte) (ToastResult, error) {
	p.content = bytes.Clone(content)
	if deadline, ok := ctx.Deadline(); ok {
		p.budget = time.Until(deadline)
	}
	return p.result, p.err
}

func TestToastXMLIsTextAndUsesBoundedDisplay(t *testing.T) {
	platform := &fakeToastPlatform{}
	client := NewToastClient(ToastOptions{Platform: platform})
	value := Toast{Title: `严重 <&> ' " $(fake)`, Message: strings.Repeat("🙂", 1100)}
	if result, err := client.Show(context.Background(), value); err != nil || result.Skipped {
		t.Fatalf("show=%+v,%v", result, err)
	}
	var document struct {
		Visual struct {
			Binding struct {
				Template string   `xml:"template,attr"`
				Text     []string `xml:"text"`
			} `xml:"binding"`
		} `xml:"visual"`
	}
	if err := xml.Unmarshal(platform.content, &document); err != nil {
		t.Fatal(err)
	}
	texts := document.Visual.Binding.Text
	if document.Visual.Binding.Template != "ToastGeneric" || len(texts) != 2 || texts[0] != value.Title || texts[1] != strings.Repeat("🙂", 1023)+"…" {
		t.Fatalf("wrong toast content: %+v", document)
	}
	if platform.budget <= 0 || platform.budget > 30*time.Second {
		t.Fatalf("unbounded notification: %s", platform.budget)
	}
	if _, err := client.Show(context.Background(), Toast{Title: " "}); err == nil {
		t.Fatal("empty notification title accepted")
	}
}

func TestToastSkipIsLoggedAndFailureRemainsVisible(t *testing.T) {
	var logs bytes.Buffer
	platform := &fakeToastPlatform{result: ToastResult{Skipped: true, Reason: "没有登录用户"}}
	client := NewToastClient(ToastOptions{Platform: platform, Logger: slog.New(slog.NewTextHandler(&logs, nil))})
	result, err := client.Show(context.Background(), Toast{Title: "fake-private-alert-title"})
	if err != nil || !result.Skipped || !strings.Contains(logs.String(), "没有登录用户") || strings.Contains(logs.String(), "fake-private-alert-title") {
		t.Fatalf("skip=%+v,%v logs=%s", result, err, &logs)
	}
	platform.result, platform.err = ToastResult{}, context.Canceled
	if _, err := client.Show(context.Background(), Toast{Title: "标题"}); !errors.Is(err, context.Canceled) {
		t.Fatalf("platform error lost: %v", err)
	}
}

func TestRichToastXMLAudioProtocolSafetyAndIcons(t *testing.T) {
	platform := &fakeToastPlatform{}
	client := NewToastClient(ToastOptions{Platform: platform})
	_, err := client.Show(context.Background(), Toast{
		Title:       "我的博客 · 严重告警",
		Lines:       []string{"HTTP 502 · 120ms", "上游连接超时"},
		Attribution: "OFFICE-PC · 14:32",
		Tone:        "critical",
		Silent:      true,
		LaunchURL:   "http://127.0.0.1:7444/#/alerts/a1/diagnostics",
		ActionLabel: "查看详情",
		ActionURL:   "javascript:alert(1)",
	})
	if err != nil {
		t.Fatal(err)
	}
	raw := string(platform.content)
	if !strings.Contains(raw, `activationType="protocol"`) || !strings.Contains(raw, `http://127.0.0.1:7444/#/alerts/a1/diagnostics`) {
		t.Fatalf("missing safe protocol launch: %s", raw)
	}
	if strings.Contains(raw, "javascript:") || strings.Contains(raw, "<actions>") {
		t.Fatalf("unsafe action protocol accepted: %s", raw)
	}
	if !strings.Contains(raw, `<audio silent="true"></audio>`) && !strings.Contains(raw, `<audio silent="true"/>`) {
		t.Fatalf("missing silent audio tag: %s", raw)
	}
	if !strings.Contains(raw, toastLogoPlaceholder) || !strings.Contains(raw, `placement="attribution"`) {
		t.Fatalf("missing logo placeholder or attribution: %s", raw)
	}
	file, b64 := toastIconSpec("critical")
	if file != "lgmon-critical-v1.png" || len(b64) < 100 {
		t.Fatalf("invalid toast icon png: file=%s len=%d", file, len(b64))
	}
}
