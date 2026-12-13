// Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor

package codex

import (
	"context"
	"strings"
	"testing"
	"time"
	"unicode/utf8"
)

func TestRPCConnCallFailsImmediatelyAfterFailPending(t *testing.T) {
	conn := &rpcConn{pending: map[string]chan rpcMessage{}}
	conn.stderr.WriteString("fatal: mock codex crashed")
	conn.failPending()

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	start := time.Now()
	_, err := conn.call(ctx, "initialize", nil)
	if err == nil {
		t.Fatal("expected error when calling on closed rpcConn")
	}
	if elapsed := time.Since(start); elapsed > 500*time.Millisecond {
		t.Fatalf("rpcConn.call stalled %v instead of failing immediately", elapsed)
	}
	if !strings.Contains(err.Error(), "mock codex crashed") {
		t.Fatalf("unexpected error: %v", err)
	}
}

func TestTruncateRunesPreservesValidChineseUTF8(t *testing.T) {
	src := strings.Repeat("波西米亚监控异常排查", 40)
	got := compactErr(src)
	if !utf8.ValidString(got) {
		t.Fatalf("compactErr produced invalid UTF-8: %q", got)
	}
	if utf8.RuneCountInString(got) != 221 {
		t.Fatalf("expected 220 runes + ellipsis, got %d runes", utf8.RuneCountInString(got))
	}
}
