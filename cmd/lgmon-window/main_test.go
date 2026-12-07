// Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor

package main

import (
	"io"
	"strings"
	"testing"
)

func TestOnlyLgmonsOwnPageOpensInTheWindow(t *testing.T) {
	for _, bad := range []string{"", "file:///C:/fake.html", "javascript:alert(1)", "http://user:pass@127.0.0.1:7444/#/start", "http://127.0.0.1:7444/?token=fake", "127.0.0.1:7444"} {
		if _, err := parseOptions([]string{"--url", bad}, io.Discard); err == nil {
			t.Fatalf("accepted %q", bad)
		}
	}
	opts, err := parseOptions([]string{"--url", "http://127.0.0.1:7444/#/start", "--data", `C:\fake-home\window`}, io.Discard)
	if err != nil || opts.start.String() != "http://127.0.0.1:7444/#/start" || opts.data != `C:\fake-home\window` {
		t.Fatalf("opts=%+v err=%v", opts, err)
	}
	if fallback := dataDir(""); !strings.Contains(strings.ToLower(fallback), "lg-monitor") {
		t.Fatalf("default data dir %q", fallback)
	}
}

func TestOnlyLgmonsOwnLinksGoToTheBrowser(t *testing.T) {
	start, _ := startURL("http://127.0.0.1:7444/#/start")
	if target, ok := external("http://127.0.0.1:7444/#/boards/main", start); !ok || target != "http://127.0.0.1:7444/#/boards/main" {
		t.Fatalf("board link: %q %v", target, ok)
	}
	// The author's pages in the header open too, exactly as written and nothing near them.
	for _, credit := range []string{"https://github.com/LFenX/lg-monitor", "https://lfen.ink/", "https://margin.lfen.ink/"} {
		if target, ok := external(credit, start); !ok || target != credit {
			t.Fatalf("credit %q: %q %v", credit, target, ok)
		}
	}
	// 留白's entry opens with a ticket in its fragment, and nothing else rides along.
	ticket := strings.Repeat("e", 120) + "." + strings.Repeat("s", 86)
	if target, ok := external("https://margin.lfen.ink/lgmon#ticket="+ticket, start); !ok || target != "https://margin.lfen.ink/lgmon#ticket="+ticket {
		t.Fatalf("留白 entry: %q %v", target, ok)
	}
	for _, other := range []string{"https://example.invalid/", "http://127.0.0.1:9999/", "file:///C:/Windows/", "http://user@127.0.0.1:7444/", "ms-settings:", "https://lfen.ink.evil.test/", "https://github.com/LFenX/lg-monitor/../../evil", "https://margin.lfen.ink/?next=https://evil.test",
		"https://margin.lfen.ink/lgmon#ticket=", "https://margin.lfen.ink/lgmon?x=1#ticket=" + ticket, "https://margin.lfen.ink.evil.test/lgmon#ticket=" + ticket, "https://margin.lfen.ink/lgmon#ticket=" + ticket + "&next=https://evil.test", "http://margin.lfen.ink/lgmon#ticket=" + ticket} {
		if _, ok := external(other, start); ok {
			t.Fatalf("opened %q", other)
		}
	}
	for _, part := range []string{"postMessage", "target === '_blank'", "dataset.launcher", "window.open", "data-lgmon-opens", "window.lgmonCustomChrome = true"} {
		if !strings.Contains(bridge, part) {
			t.Fatalf("bridge lacks %q", part)
		}
	}
	// The script runs before <html> exists: a bare document.documentElement access would throw and leave the
	// page without the flag and the link handler, which is how U7 shipped.
	if strings.Contains(bridge, "document.documentElement.dataset") && !strings.Contains(bridge, "if (document.documentElement)") ||
		strings.Index(bridge, "window.lgmonLauncher = true") > strings.Index(bridge, "documentElement") {
		t.Fatal("the bridge touches documentElement before it can exist")
	}
}

func TestWebHandoffSelectsTheMonitorWindowAndSupportsApply(t *testing.T) {
	parse := func(port, profile, action string) options {
		t.Helper()
		o, err := parseOptions([]string{"--url", "http://127.0.0.1:" + port + "/#/start", "--data", profile, "--update-action", action}, io.Discard)
		if err != nil {
			t.Fatal(err)
		}
		return o
	}
	a := parse("7444", "fake-profile", "")
	b := parse("7444", "fake-profile", "download")
	c := parse("7444", "fake-profile", "apply")
	if a.windowClass() != b.windowClass() || a.windowClass() != c.windowClass() || b.updateAction != "download" || c.updateAction != "apply" ||
		a.windowClass() == parse("8444", "fake-profile", "check").windowClass() ||
		a.windowClass() == parse("7444", "other-profile", "").windowClass() {
		t.Fatal("update handoff did not target the matching window")
	}
	if _, err := parseOptions([]string{"--url", "http://127.0.0.1:7444/#/start", "--update-action", "invalid"}, io.Discard); err == nil {
		t.Fatal("accepted unknown update action")
	}
}

func TestWindowStatePersistenceAndCompactDetection(t *testing.T) {
	dir := t.TempDir()
	def := loadWindowState(dir)
	if def.Width != windowWidth || def.Height != windowHeight || def.Maximized {
		t.Fatalf("unexpected default window state: %+v", def)
	}
	saveWindowState(dir, windowState{Width: 1440, Height: 900, Maximized: true})
	got := loadWindowState(dir)
	if got.Width != 1440 || got.Height != 900 || !got.Maximized {
		t.Fatalf("unexpected saved window state: %+v", got)
	}
	// Compact dimensions (< minSavedWidth) must not overwrite desktop state.
	saveWindowState(dir, windowState{Width: compactWidth, Height: compactHeight})
	after := loadWindowState(dir)
	if after.Width != 1440 || after.Height != 900 {
		t.Fatalf("compact write clobbered desktop state: %+v", after)
	}
	startU, _ := startURL("http://127.0.0.1:7444/#/start")
	boardU, _ := startURL("http://127.0.0.1:7444/#/")
	if !isCompactURL(startU) || isCompactURL(boardU) {
		t.Fatalf("compact URL detection mismatch: start=%v board=%v", isCompactURL(startU), isCompactURL(boardU))
	}
}
