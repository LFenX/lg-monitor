// Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor

package app

import (
	"bufio"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/LFenX/lg-monitor/internal/codex"
	"github.com/LFenX/lg-monitor/internal/notify"
)

type channelToastClient struct {
	mu     sync.Mutex
	toasts []notify.Toast
	notify chan notify.Toast
}

func newChannelToastClient() *channelToastClient {
	return &channelToastClient{notify: make(chan notify.Toast, 8)}
}

func (c *channelToastClient) Show(_ context.Context, value notify.Toast) (notify.ToastResult, error) {
	c.mu.Lock()
	c.toasts = append(c.toasts, value)
	c.mu.Unlock()
	select {
	case c.notify <- value:
	default:
	}
	return notify.ToastResult{}, nil
}

func (c *channelToastClient) count() int {
	c.mu.Lock()
	defer c.mu.Unlock()
	return len(c.toasts)
}

func TestAssistantAskUserToolQuestionCardToastAndSecretRedaction(t *testing.T) {
	f := newAPIFixture(t)
	f.samples(t)
	toastClient := newChannelToastClient()
	f.backend.options.Toast = toastClient
	f.backend.options.PanelURL = func() string { return "http://127.0.0.1:17444" }
	rt := &fakeCodexRuntime{probe: defaultFakeProbe()}
	f.backend.options.Codex = rt
	f.request(t, "PUT", "/api/v1/assistant", "config", `{"action":"auto_detect"}`, 200)

	server := httptest.NewServer(f.server)
	t.Cleanup(func() {
		f.server.Close()
		server.Close()
	})

	var (
		mu          sync.Mutex
		sawAskTool  bool
		toolOutJSON string
	)
	rt.onTurn = func(ctx context.Context, req codex.TurnRequest, cb codex.Callbacks) error {
		mu.Lock()
		for _, dt := range req.DynamicTools {
			if dt.Name == "ask_user" {
				sawAskTool = true
			}
		}
		mu.Unlock()
		_ = cb.OnThreadReady("thr-ask-1", "0.172.0", "gpt-5.4-codex")
		res := cb.OnDynamicToolCall(ctx, "call-ask-1", "ask_user", json.RawMessage(`{
			"title": "确认告警阈值",
			"questions": [
				{
					"id": "mode",
					"header": "告警级别",
					"question": "希望把内存告警设为哪一档？",
					"options": [
						{"label": "85% 预警", "description": "提前提醒"},
						{"label": "95% 严重", "description": "仅紧急提醒"}
					]
				},
				{
					"id": "pin",
					"header": "确认口令",
					"question": "输入测试口令",
					"isSecret": true
				}
			]
		}`))
		mu.Lock()
		toolOutJSON = res.Output
		mu.Unlock()
		if !res.Success {
			t.Errorf("ask_user tool failed: %s", res.Output)
		}
		_ = cb.OnTextDelta("ans-1", "已按你的选择完成配置。")
		return nil
	}

	req, _ := http.NewRequest(http.MethodPost, server.URL+"/api/v1/assistant/chat", strings.NewReader(`{"messages":[{"role":"user","text":"帮我配置内存告警"}]}`))
	req.Header.Set("Authorization", "Bearer fake-config")
	req.Header.Set("Content-Type", "application/json")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()

	var (
		evName           string
		questionID       string
		sawAnsweredEvent bool
		answeredRaw      string
		gotReplyText     string
	)
	scanner := bufio.NewScanner(resp.Body)
	for scanner.Scan() {
		line := scanner.Text()
		if v, ok := strings.CutPrefix(line, "event: "); ok {
			evName = v
		} else if v, ok := strings.CutPrefix(line, "data: "); ok {
			switch evName {
			case "question":
				var p struct {
					ID        string `json:"id"`
					Title     string `json:"title"`
					ExpiresAt int64  `json:"expiresAt"`
					Questions []struct {
						ID       string `json:"id"`
						IsSecret bool   `json:"isSecret"`
					} `json:"questions"`
				}
				if err := json.Unmarshal([]byte(v), &p); err != nil {
					t.Fatalf("decode question event: %v", err)
				}
				if p.ID == "" || p.Title != "确认告警阈值" || len(p.Questions) != 2 || p.ExpiresAt <= 0 {
					t.Fatalf("unexpected question event: %s", v)
				}
				questionID = p.ID
				// Submit answer asynchronously from the user while SSE stays open!
				go func(qid string) {
					body := `{"id":"` + qid + `","answers":{"mode":["85% 预警"],"pin":["super-secret-pin-42"]}}`
					ansReq, _ := http.NewRequest(http.MethodPost, server.URL+"/api/v1/assistant/question", strings.NewReader(body))
					ansReq.Header.Set("Authorization", "Bearer fake-config")
					ansReq.Header.Set("Content-Type", "application/json")
					ansResp, err := http.DefaultClient.Do(ansReq)
					if err != nil {
						t.Errorf("POST /assistant/question failed: %v", err)
						return
					}
					defer ansResp.Body.Close()
					if ansResp.StatusCode != http.StatusOK {
						t.Errorf("POST /assistant/question status = %d", ansResp.StatusCode)
					}
				}(questionID)
			case "question_answered":
				sawAnsweredEvent = true
				answeredRaw = v
			case "text":
				var p struct {
					Delta string `json:"delta"`
				}
				_ = json.Unmarshal([]byte(v), &p)
				gotReplyText += p.Delta
			}
		}
	}

	if questionID == "" {
		t.Fatal("never received question SSE event")
	}
	if !sawAnsweredEvent {
		t.Fatal("never received question_answered SSE event")
	}
	// Secret value must be redacted from SSE history, while still returned to Codex tool output in memory.
	if strings.Contains(answeredRaw, "super-secret-pin-42") || !strings.Contains(answeredRaw, "••••••") {
		t.Fatalf("expected secret answer redaction in SSE event, got %s", answeredRaw)
	}
	mu.Lock()
	askRegistered := sawAskTool
	out := toolOutJSON
	mu.Unlock()
	if !askRegistered {
		t.Fatal("ask_user dynamic tool was not registered on Codex turn")
	}
	if !strings.Contains(out, `"answered":true`) || !strings.Contains(out, "85% 预警") || !strings.Contains(out, "super-secret-pin-42") {
		t.Fatalf("unexpected ask_user tool output: %s", out)
	}
	if gotReplyText != "已按你的选择完成配置。" {
		t.Fatalf("unexpected reply text: %q", gotReplyText)
	}

	// Verify native OS system popup notification was triggered with clickable link to Bohemia.
	select {
	case toast := <-toastClient.notify:
		if !strings.Contains(toast.Title, "确认告警阈值") {
			t.Fatalf("unexpected toast title: %q", toast.Title)
		}
		if !strings.Contains(toast.Message, "85% 预警") {
			t.Fatalf("expected option preview in toast message, got %q", toast.Message)
		}
		if toast.LaunchURL != "http://panel.example.test/#/assistant" {
			t.Fatalf("unexpected LaunchURL: %q", toast.LaunchURL)
		}
		if toast.Group != "lgmon-bohemia" || toast.Silent {
			t.Fatalf("unexpected toast group/silent: %+v", toast)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("timed out waiting for system popup toast notification")
	}

	// Verify effectivePanelURL falls back to live PanelURL when PublicBaseURL is empty.
	if got := f.backend.effectivePanelURL(nil); got != "http://127.0.0.1:17444" {
		t.Fatalf("effectivePanelURL fallback = %q, want http://127.0.0.1:17444", got)
	}
}

func TestAssistantNativeCodexUserInputAndQuestionNotifyToggle(t *testing.T) {
	f := newAPIFixture(t)
	f.samples(t)
	toastClient := newChannelToastClient()
	f.backend.options.Toast = toastClient
	rt := &fakeCodexRuntime{probe: defaultFakeProbe()}
	f.backend.options.Codex = rt
	f.request(t, "PUT", "/api/v1/assistant", "config", `{"action":"auto_detect"}`, 200)

	// Toggle questionNotify off via PUT /api/v1/assistant without triggering a Codex probe failure.
	res := f.request(t, "PUT", "/api/v1/assistant", "config", `{"questionNotify":false}`, 200)
	var st struct {
		Codex struct {
			QuestionNotify bool `json:"questionNotify"`
		} `json:"codex"`
	}
	if err := json.Unmarshal(res.Body.Bytes(), &st); err != nil {
		t.Fatalf("decode assistant status: %v", err)
	}
	if st.Codex.QuestionNotify {
		t.Fatal("expected questionNotify=false after disabling")
	}

	server := httptest.NewServer(f.server)
	t.Cleanup(func() {
		f.server.Close()
		server.Close()
	})

	var nativeRes codex.UserInputResponse
	rt.onTurn = func(ctx context.Context, _ codex.TurnRequest, cb codex.Callbacks) error {
		nativeRes = cb.OnUserInput(ctx, codex.UserInputRequest{
			CallID: "native-1",
			Questions: []codex.UserInputQuestion{
				{
					ID:       "env",
					Header:   "环境",
					Question: "选择目标环境",
					Options:  []codex.UserInputOption{{Label: "生产"}, {Label: "测试"}},
				},
			},
			IsBlocking: true,
		})
		_ = cb.OnTextDelta("ans-native", "已选择环境。")
		return nil
	}

	req, _ := http.NewRequest(http.MethodPost, server.URL+"/api/v1/assistant/chat", strings.NewReader(`{"messages":[{"role":"user","text":"部署服务"}]}`))
	req.Header.Set("Authorization", "Bearer fake-config")
	req.Header.Set("Content-Type", "application/json")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()

	var evName string
	scanner := bufio.NewScanner(resp.Body)
	for scanner.Scan() {
		line := scanner.Text()
		if v, ok := strings.CutPrefix(line, "event: "); ok {
			evName = v
		} else if v, ok := strings.CutPrefix(line, "data: "); ok && evName == "question" {
			var p struct {
				ID string `json:"id"`
			}
			_ = json.Unmarshal([]byte(v), &p)
			go func(qid string) {
				ansReq, _ := http.NewRequest(http.MethodPost, server.URL+"/api/v1/assistant/question", strings.NewReader(`{"id":"`+qid+`","answers":{"env":["测试"]}}`))
				ansReq.Header.Set("Authorization", "Bearer fake-config")
				ansReq.Header.Set("Content-Type", "application/json")
				ansResp, err := http.DefaultClient.Do(ansReq)
				if err == nil {
					ansResp.Body.Close()
				}
			}(p.ID)
		}
	}

	if nativeRes.Cancelled || len(nativeRes.Answers["env"]) != 1 || nativeRes.Answers["env"][0] != "测试" {
		t.Fatalf("unexpected native OnUserInput result: %+v", nativeRes)
	}
	time.Sleep(80 * time.Millisecond)
	if toastClient.count() != 0 {
		t.Fatalf("expected 0 system toasts when questionNotify=false, got %d", toastClient.count())
	}
}
