// Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor

package notify

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/LFenX/lg-monitor/internal/androidrt"
)

type androidToastMessage struct {
	Title         string   `json:"title"`
	Message       string   `json:"message,omitempty"`
	Lines         []string `json:"lines,omitempty"`
	Attribution   string   `json:"attribution,omitempty"`
	Tone          string   `json:"tone,omitempty"`
	Tag           string   `json:"tag,omitempty"`
	Group         string   `json:"group,omitempty"`
	Silent        bool     `json:"silent,omitempty"`
	Sound         string   `json:"sound,omitempty"`
	SuppressPopup bool     `json:"suppressPopup,omitempty"`
	ExpireSeconds int      `json:"expireSeconds,omitempty"`
	LaunchURL     string   `json:"launchUrl,omitempty"`
	ActionLabel   string   `json:"actionLabel,omitempty"`
	ActionURL     string   `json:"actionUrl,omitempty"`
}

type androidToastPlatform struct {
	client *http.Client
}

func newAndroidToastPlatform() androidToastPlatform {
	return androidToastPlatform{
		client: &http.Client{Timeout: 5 * time.Second},
	}
}

func isLoopbackNotifyURL(raw string) bool {
	parsed, err := url.Parse(strings.TrimSpace(raw))
	if err != nil || parsed.Scheme != "http" || parsed.Host == "" {
		return false
	}
	host := parsed.Hostname()
	if strings.EqualFold(host, "localhost") {
		return true
	}
	ip := net.ParseIP(host)
	return ip != nil && ip.IsLoopback()
}

func (p androidToastPlatform) Deliver(ctx context.Context, _ []byte) (ToastResult, error) {
	return ToastResult{Skipped: true, Reason: "Android 通知需要结构化负载"}, nil
}

func (p androidToastPlatform) DeliverToast(ctx context.Context, value Toast) (ToastResult, error) {
	endpoint, secret := androidrt.NotifyConfig()
	if endpoint == "" {
		return ToastResult{Skipped: true, Reason: "Android 通知通道尚未就绪"}, nil
	}
	if !isLoopbackNotifyURL(endpoint) {
		return ToastResult{}, fmt.Errorf("Android 通知回调地址必须是本机回环 HTTP 地址")
	}
	payload := androidToastMessage{
		Title:         truncateToastRunes(strings.TrimSpace(value.Title), 128),
		Message:       truncateToastRunes(strings.TrimSpace(value.Message), 1024),
		Attribution:   truncateToastRunes(strings.TrimSpace(value.Attribution), 128),
		Tone:          normalizeToastTone(value.Tone),
		Tag:           sanitizeToastKey(value.Tag, 64),
		Group:         sanitizeToastKey(value.Group, 64),
		Silent:        value.Silent,
		Sound:         strings.TrimSpace(value.Sound),
		SuppressPopup: value.SuppressPopup,
		ExpireSeconds: value.ExpireSeconds,
		LaunchURL:     safeToastURL(value.LaunchURL),
		ActionLabel:   truncateToastRunes(strings.TrimSpace(value.ActionLabel), 32),
		ActionURL:     safeToastURL(value.ActionURL),
	}
	for _, line := range value.Lines {
		if trimmed := strings.TrimSpace(line); trimmed != "" {
			payload.Lines = append(payload.Lines, truncateToastRunes(trimmed, 320))
			if len(payload.Lines) >= 4 {
				break
			}
		}
	}
	body, err := json.Marshal(payload)
	if err != nil {
		return ToastResult{}, fmt.Errorf("编码 Android 通知失败：%w", err)
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, bytes.NewReader(body))
	if err != nil {
		return ToastResult{}, fmt.Errorf("构造 Android 通知请求失败：%w", err)
	}
	req.Header.Set("Content-Type", "application/json")
	if secret != "" {
		req.Header.Set("X-Lgmon-Android-Secret", secret)
	}
	client := p.client
	if client == nil {
		client = &http.Client{Timeout: 5 * time.Second}
	}
	resp, err := client.Do(req)
	if err != nil {
		return ToastResult{}, fmt.Errorf("发送 Android 通知失败：%w", err)
	}
	defer resp.Body.Close()
	_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 4096))
	if resp.StatusCode == http.StatusNoContent || (resp.StatusCode >= 200 && resp.StatusCode < 300) {
		return ToastResult{}, nil
	}
	if resp.StatusCode == http.StatusForbidden {
		return ToastResult{Skipped: true, Reason: "Android 系统通知权限未开启"}, nil
	}
	return ToastResult{}, fmt.Errorf("Android 通知回调返回 HTTP %d", resp.StatusCode)
}
