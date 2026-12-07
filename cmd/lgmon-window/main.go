// Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor

// Command lgmon-window is lgmon's Windows desktop window: it displays all boards, services, devices,
// alerts, and settings directly in a native WebView2 window while keeping browser access one click away.
// lgmon.exe starts it; it is not meant to be run by hand.
package main

import (
	"crypto/sha256"
	"flag"
	"fmt"
	"io"
	"net/url"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"github.com/LFenX/lg-monitor/internal/license"
	"github.com/LFenX/lg-monitor/internal/update"
)

// Logical size of the desktop window (and optional compact overview widget); scaled to the screen's DPI.
const (
	windowWidth   = 1360
	windowHeight  = 860
	compactWidth  = 460
	compactHeight = 760
	minWidth      = 400
	minHeight     = 560
)

func isCompactURL(u *url.URL) bool {
	if u == nil {
		return false
	}
	frag := strings.TrimPrefix(strings.TrimSpace(u.Fragment), "/")
	return frag == "start" || strings.HasPrefix(frag, "start/") || strings.HasPrefix(frag, "start?")
}

// version is set at build time; a development build does not look for updates.
var version = "dev"

type options struct {
	start        *url.URL
	data         string
	updateAction string
}

func main() { os.Exit(run(os.Args[1:], os.Stderr)) }

func parseOptions(args []string, stderr io.Writer) (options, error) {
	flags := flag.NewFlagSet("lgmon-window", flag.ContinueOnError)
	flags.SetOutput(stderr)
	address := flags.String("url", "", "lgmon 窗口的地址，例如 http://127.0.0.1:7444/#/")
	action := flags.String("update-action", "", "在小窗检查、下载或自动安装更新（check、download 或 apply）")
	data := flags.String("data", "", "窗口的浏览器数据目录；省略时放在本人的 %LOCALAPPDATA%\\lg-monitor\\window")
	if err := flags.Parse(args); err != nil {
		return options{}, err
	}
	start, err := startURL(*address)
	if err != nil {
		return options{}, err
	}
	if *action != "" && *action != "check" && *action != "download" && *action != "apply" {
		return options{}, fmt.Errorf("更新小窗只接受 check、download 或 apply 操作")
	}
	return options{start: start, data: dataDir(*data), updateAction: *action}, nil
}

// Distinct monitor addresses and browser profiles must not forward update requests to one another.
func (o options) windowClass() string {
	key := strings.ToLower(o.start.Scheme + "://" + o.start.Host + "|" + filepath.Clean(o.data))
	digest := sha256.Sum256([]byte(key))
	return fmt.Sprintf("lgmonWindow-%x", digest[:12])
}

// startURL accepts only lgmon's own page: an HTTP(S) address without credentials or a query.
func startURL(raw string) (*url.URL, error) {
	address, err := url.Parse(strings.TrimSpace(raw))
	if err != nil || (address.Scheme != "http" && address.Scheme != "https") || address.Host == "" || address.User != nil || address.RawQuery != "" {
		return nil, fmt.Errorf("--url 必须是 lgmon 的 HTTP/HTTPS 地址，不能带凭据或查询参数")
	}
	return address, nil
}

func dataDir(flagValue string) string {
	if flagValue != "" {
		return flagValue
	}
	if base, err := os.UserCacheDir(); err == nil {
		return filepath.Join(base, "lg-monitor", "window")
	}
	return filepath.Join(os.TempDir(), "lgmon-window")
}

// updateDir holds downloaded installers; LGMON_UPDATE_DIR moves it for development and tests.
func updateDir() string {
	if dir := os.Getenv("LGMON_UPDATE_DIR"); dir != "" {
		return dir
	}
	if base, err := os.UserCacheDir(); err == nil {
		return filepath.Join(base, "lg-monitor", "updates")
	}
	return filepath.Join(os.TempDir(), "lgmon-updates")
}

// revealWait is how long an open page has to mark its title before a new page opens instead.
const revealWait = 1500 * time.Millisecond

// updateFeed is where releases are read; LGMON_UPDATE_FEED points it at a local fake release for testing.
func updateFeed() string {
	if feed := os.Getenv("LGMON_UPDATE_FEED"); feed != "" {
		return feed
	}
	return update.DefaultFeed
}

// credits are the author's pages the window's header links to; they are the only addresses outside lgmon a
// page may open, and only exactly as written here.
var credits = []string{"https://github.com/LFenX/lg-monitor", "https://lfen.ink/", "https://margin.lfen.ink/"}

// external is a link the page asked to open outside the window. Only lgmon's own pages, the credits and 留白's
// entry with a ticket go to the browser, so nothing the page shows can send the person somewhere else.
func external(target string, start *url.URL) (string, bool) {
	if license.IsMarginURL(strings.TrimSpace(target)) {
		return strings.TrimSpace(target), true
	}
	address, err := url.Parse(strings.TrimSpace(target))
	if err == nil && slices.Contains(credits, address.String()) {
		return address.String(), true
	}
	if err != nil || address.User != nil || !strings.EqualFold(address.Scheme, start.Scheme) || !strings.EqualFold(address.Host, start.Host) {
		return "", false
	}
	return address.String(), true
}

// bridge runs before the page's own scripts. Internal lgmon links stay inside the desktop app window;
// explicit browser actions (data-open-browser), author credits, and ticketed 留白 entries open in the
// system browser (reusing an existing lgmon tab via /api/v1/pages/reveal when available).
//
// A link marked data-lgmon-opens is opened by the page itself (through window.open below), such as 留白's entry,
// which needs a ticket first.
//
// It runs as the document is created, before <html> exists, so nothing here may assume document.documentElement.
const bridge = `(() => {
  window.lgmonLauncher = true;
  window.lgmonDesktop = true;
  window.lgmonCustomChrome = true;
  const post = (href) => {
    const target = new URL(href, location.href);
    if (target.origin !== location.origin) {
      window.chrome.webview.postMessage(JSON.stringify({ open: target.href }));
      return;
    }
    const nonce = Math.floor(Math.random() * 65536).toString(16).padStart(4, '0');
    let token = '';
    try {
      token = sessionStorage.getItem('lgmon-token') || localStorage.getItem('lgmon-token-keep') ||
        JSON.parse(document.getElementById('lgmon-session').textContent).token || '';
    } catch {}
    const done = (reused) => window.chrome.webview.postMessage(JSON.stringify({ open: target.href, reveal: reused ? nonce : '' }));
    fetch('/api/v1/pages/reveal', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ hash: target.hash || '#/', nonce, reuse: true }),
    }).then(r => r.ok ? r.json() : {}).then(r => done(r.reused === true), () => done(false));
  };
  const mark = () => { if (document.documentElement) document.documentElement.dataset.launcher = ''; };
  mark();
  document.addEventListener('DOMContentLoaded', mark);
  document.addEventListener('click', (event) => {
    const link = event.target instanceof Element ? event.target.closest('a[href]') : null;
    if (!link || link.hasAttribute('data-lgmon-opens')) return;
    const href = new URL(link.href, location.href);
    if (link.hasAttribute('data-open-browser')) {
      event.preventDefault();
      post(href.href);
      return;
    }
    if (href.origin === location.origin && link.target === '_blank') {
      event.preventDefault();
      location.hash = href.hash || '#/';
      return;
    }
    if (link.target === '_blank' || href.origin !== location.origin) {
      event.preventDefault();
      post(href.href);
    }
  }, true);
  window.addEventListener('keydown', (event) => {
    if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const tag = event.target instanceof Element ? event.target.tagName : '';
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    if (event.key === 'ArrowLeft') { event.preventDefault(); history.back(); }
    else if (event.key === 'ArrowRight') { event.preventDefault(); history.forward(); }
  });
  window.open = (href) => { if (href) post(String(href)); return null; };
})();`
