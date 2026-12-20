// Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor

package update

import (
	"bufio"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"encoding/xml"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"time"
)

var blockedPrefixes = []netip.Prefix{
	netip.MustParsePrefix("0.0.0.0/8"),           // RFC 1122 "this network"
	netip.MustParsePrefix("100.64.0.0/10"),       // RFC 6598 CGNAT / Tailscale IPv4
	netip.MustParsePrefix("192.0.0.0/24"),        // IETF protocol assignments
	netip.MustParsePrefix("192.0.2.0/24"),        // TEST-NET-1
	netip.MustParsePrefix("198.51.100.0/24"),     // TEST-NET-2
	netip.MustParsePrefix("203.0.113.0/24"),      // TEST-NET-3
	netip.MustParsePrefix("240.0.0.0/4"),         // reserved / broadcast
	netip.MustParsePrefix("::/96"),               // deprecated IPv4-compatible IPv6
	netip.MustParsePrefix("::ffff:0:0:0/96"),     // RFC 2765 SIIT
	netip.MustParsePrefix("64:ff9b::/96"),        // RFC 6052 NAT64 well-known
	netip.MustParsePrefix("64:ff9b:1::/48"),      // RFC 8215 NAT64 local-use
	netip.MustParsePrefix("100::/64"),            // RFC 6666 discard-only
	netip.MustParsePrefix("2001::/32"),           // Teredo
	netip.MustParsePrefix("2001:db8::/32"),       // documentation
	netip.MustParsePrefix("2002::/16"),           // 6to4
	netip.MustParsePrefix("fd7a:115c:a1e0::/48"), // Tailscale IPv6 ULA
}

// Note: 198.18.0.0/15 is intentionally NOT blocked because Clash/Mihomo/sing-box TUN Fake-IP uses it for public DNS.

// IsBlockedIP reports whether ip belongs to loopback, private, link-local, NAT64, CGNAT/Tailscale, or non-global ranges.
func IsBlockedIP(addr netip.Addr) bool {
	if !addr.IsValid() {
		return true
	}
	ip := addr.WithZone("").Unmap()
	if !ip.IsGlobalUnicast() ||
		ip.IsLoopback() ||
		ip.IsPrivate() ||
		ip.IsLinkLocalUnicast() ||
		ip.IsLinkLocalMulticast() ||
		ip.IsMulticast() ||
		ip.IsUnspecified() {
		return true
	}
	for _, pref := range blockedPrefixes {
		if pref.Contains(ip) {
			return true
		}
	}
	return false
}

func isNumericIPv4Literal(host string) bool {
	if host == "" {
		return false
	}
	parts := strings.Split(host, ".")
	if len(parts) < 1 || len(parts) > 4 {
		return false
	}
	for _, p := range parts {
		if p == "" {
			return false
		}
		if _, err := strconv.ParseUint(p, 0, 32); err != nil {
			return false
		}
	}
	return true
}

func isLoopbackHost(host string) bool {
	h := strings.TrimRight(strings.ToLower(strings.TrimSpace(host)), ".")
	if h == "localhost" {
		return true
	}
	addr, err := netip.ParseAddr(h)
	return err == nil && addr.WithZone("").Unmap().IsLoopback()
}

func isPrivateOrLocalHost(host string) bool {
	h := strings.TrimRight(strings.ToLower(strings.TrimSpace(host)), ".")
	if h == "" ||
		h == "localhost" ||
		h == "localhost.localdomain" ||
		strings.HasSuffix(h, ".localhost") ||
		strings.HasSuffix(h, ".local") ||
		strings.HasSuffix(h, ".internal") ||
		!strings.Contains(h, ".") {
		return true
	}
	if addr, err := netip.ParseAddr(h); err == nil {
		return IsBlockedIP(addr)
	}
	// Reject shorthand/octal/hex/decimal IPv4 literals (e.g. 127.1, 0177.0.0.1, 0x7f000001, 2130706433).
	if isNumericIPv4Literal(h) {
		return true
	}
	return false
}

func isLoopbackURL(rawURL string) bool {
	u, err := url.Parse(strings.TrimSpace(rawURL))
	return err == nil && u.Hostname() != "" && isLoopbackHost(u.Hostname())
}

// SafeURL reports whether rawURL is a safe HTTP(S) link without embedded credentials or shell metacharacters.
// Plain HTTP and loopback hosts are allowed only when allowLoopbackHTTP is true (e.g. local test feeds).
func SafeURL(rawURL string, allowLoopbackHTTP bool) bool {
	trimmed := strings.TrimSpace(rawURL)
	if trimmed == "" || strings.ContainsAny(trimmed, "\\\"' \t\r\n\x00") {
		return false
	}
	u, err := url.Parse(trimmed)
	if err != nil || u.Hostname() == "" || u.User != nil {
		return false
	}
	switch strings.ToLower(u.Scheme) {
	case "https":
		return !isPrivateOrLocalHost(u.Hostname()) || (allowLoopbackHTTP && isLoopbackHost(u.Hostname()))
	case "http":
		return allowLoopbackHTTP && isLoopbackHost(u.Hostname())
	default:
		return false
	}
}

// SafeRedirectPolicy prevents HTTPS->HTTP downgrades, credentialed URLs, and SSRF redirects to private/loopback targets.
func SafeRedirectPolicy(req *http.Request, via []*http.Request) error {
	if len(via) >= 10 {
		return fmt.Errorf("重定向次数过多")
	}
	scheme := strings.ToLower(req.URL.Scheme)
	if (scheme != "https" && scheme != "http") || req.URL.Hostname() == "" {
		return fmt.Errorf("拒绝重定向到无效地址")
	}
	if req.URL.User != nil {
		return fmt.Errorf("拒绝重定向到带认证信息的地址")
	}
	if len(via) == 0 {
		return nil
	}
	for _, prev := range via {
		if strings.EqualFold(prev.URL.Scheme, "https") && scheme != "https" {
			return fmt.Errorf("拒绝从 HTTPS 降级重定向到非加密地址")
		}
	}
	origLoopback := isLoopbackHost(via[0].URL.Hostname())
	targetHost := req.URL.Hostname()
	if origLoopback {
		// Even from a loopback test feed, never allow redirecting out to non-loopback private/metadata IPs.
		if !isLoopbackHost(targetHost) && isPrivateOrLocalHost(targetHost) {
			return fmt.Errorf("拒绝重定向到内网地址")
		}
		return nil
	}
	if isPrivateOrLocalHost(targetHost) {
		return fmt.Errorf("拒绝重定向到本地或内网地址")
	}
	return nil
}

type expectedProxyKey struct{}

type safeRoundTripper struct {
	base            *http.Transport
	allowLoopback   bool
	restrictDefault bool
	selectProxy     func(*http.Request) (*url.URL, error)
}

func isTrustedDefaultUpdateHost(host string) bool {
	h := strings.TrimRight(strings.ToLower(strings.TrimSpace(host)), ".")
	return h == "github.com" ||
		h == "api.github.com" ||
		strings.HasSuffix(h, ".githubusercontent.com") ||
		h == "license.lfen.ink"
}

func proxyDialAddr(u *url.URL) string {
	if u == nil || u.Hostname() == "" {
		return ""
	}
	port := u.Port()
	if port == "" {
		switch strings.ToLower(u.Scheme) {
		case "https":
			port = "443"
		case "socks5", "socks5h":
			port = "1080"
		default:
			port = "80"
		}
	}
	return net.JoinHostPort(u.Hostname(), port)
}

// ParseWindowsProxyServer parses WinINET's ProxyServer registry value into a proxy URL for HTTPS
// requests, supporting plain "host:port", explicit URLs, and semicolon-delimited scheme maps
// (e.g. "https=host:port;http=host:port;socks=host:port").
func ParseWindowsProxyServer(raw string) *url.URL {
	server := strings.TrimSpace(raw)
	if server == "" {
		return nil
	}
	selected := ""
	defaultScheme := "http://"
	if strings.Contains(server, "=") {
		var httpsVal, socksVal string
		for _, part := range strings.Split(server, ";") {
			part = strings.TrimSpace(part)
			if part == "" {
				continue
			}
			k, v, ok := strings.Cut(part, "=")
			if !ok {
				continue
			}
			k = strings.ToLower(strings.TrimSpace(k))
			v = strings.TrimSpace(v)
			if v == "" {
				continue
			}
			switch k {
			case "https":
				if httpsVal == "" {
					httpsVal = v
				}
			case "socks", "socks5", "socks5h":
				if socksVal == "" {
					socksVal = v
				}
			}
		}
		switch {
		case httpsVal != "":
			selected = httpsVal
			defaultScheme = "http://"
		case socksVal != "":
			selected = socksVal
			defaultScheme = "socks5://"
		default:
			return nil
		}
	} else {
		selected = strings.TrimSpace(strings.Trim(server, ";"))
		if selected == "" || strings.Contains(selected, ";") {
			return nil
		}
	}
	if !strings.Contains(selected, "://") {
		selected = defaultScheme + selected
	}
	address, err := url.Parse(selected)
	if err != nil || address.Hostname() == "" || strings.ContainsAny(address.Hostname(), "=;") {
		return nil
	}
	switch strings.ToLower(address.Scheme) {
	case "http", "https", "socks5", "socks5h":
		return address
	default:
		return nil
	}
}

func validateTargetHostIPs(ctx context.Context, host string, allowLoopback bool) ([]netip.Addr, error) {
	if isPrivateOrLocalHost(host) && !(allowLoopback && isLoopbackHost(host)) {
		return nil, fmt.Errorf("拒绝连接到本地或内网地址")
	}
	ips, err := net.DefaultResolver.LookupNetIP(ctx, "ip", host)
	if err != nil {
		return nil, err
	}
	allowed := make([]netip.Addr, 0, len(ips))
	for _, ip := range ips {
		unmapped := ip.WithZone("").Unmap()
		if IsBlockedIP(unmapped) && !(allowLoopback && unmapped.IsLoopback()) {
			return nil, fmt.Errorf("目标域名解析到受限的本地或内网地址")
		}
		allowed = append(allowed, unmapped)
	}
	if len(allowed) == 0 {
		return nil, fmt.Errorf("无法解析目标主机地址")
	}
	return allowed, nil
}

func (s *safeRoundTripper) RoundTrip(req *http.Request) (*http.Response, error) {
	if req == nil || req.URL == nil || !SafeURL(req.URL.String(), s.allowLoopback) {
		return nil, fmt.Errorf("拒绝访问受限或无效的更新地址")
	}
	host := req.URL.Hostname()
	if s.restrictDefault && !isTrustedDefaultUpdateHost(host) {
		return nil, fmt.Errorf("拒绝访问非官方更新域名：%s", host)
	}
	proxyURL, err := s.selectProxy(req)
	if err != nil {
		return nil, err
	}
	if proxyURL != nil {
		// For custom (non-default) proxied feeds, also verify DNS when available so DNS-to-internal SSRF is blocked.
		if !s.restrictDefault {
			if _, err := validateTargetHostIPs(req.Context(), host, s.allowLoopback); err != nil {
				return nil, err
			}
		}
		if addr := proxyDialAddr(proxyURL); addr != "" {
			req = req.Clone(context.WithValue(req.Context(), expectedProxyKey{}, addr))
		}
	}
	return s.base.RoundTrip(req)
}

// NewSafeHTTPClient builds an HTTP client with SafeRedirectPolicy and dial-time DNS/IP SSRF protection
// while still allowing connections to the user's configured HTTP/HTTPS proxy (e.g. local Clash).
// Loopback dials are permitted only when feedURL explicitly targets a loopback test server.
func NewSafeHTTPClient(fallbackProxy *url.URL, responseHeaderTimeout time.Duration, feedURL string) *http.Client {
	allowLoopback := isLoopbackURL(feedURL)
	restrictDefault := feedURL == "" || feedURL == DefaultFeed
	transport := http.DefaultTransport.(*http.Transport).Clone()
	selectProxy := func(request *http.Request) (*url.URL, error) {
		if address, err := http.ProxyFromEnvironment(request); address != nil || err != nil {
			return address, err
		}
		// Bypass proxy only for explicit loopback hosts (never single-label intranet names or numeric literals).
		if isLoopbackHost(request.URL.Hostname()) {
			return nil, nil
		}
		return fallbackProxy, nil
	}
	transport.Proxy = selectProxy
	baseDialer := &net.Dialer{Timeout: 15 * time.Second, KeepAlive: 30 * time.Second}
	transport.DialContext = func(ctx context.Context, network, addr string) (net.Conn, error) {
		if expected, ok := ctx.Value(expectedProxyKey{}).(string); ok && strings.EqualFold(addr, expected) {
			return baseDialer.DialContext(ctx, network, addr)
		}
		host, port, err := net.SplitHostPort(addr)
		if err != nil {
			return nil, err
		}
		allowed, err := validateTargetHostIPs(ctx, host, allowLoopback)
		if err != nil {
			return nil, err
		}
		// Try each validated IP literal directly (supporting dual-stack & localhost [::1, 127.0.0.1] without DNS rebinding).
		var lastErr error
		for _, ip := range allowed {
			if ctx.Err() != nil {
				return nil, ctx.Err()
			}
			conn, dialErr := baseDialer.DialContext(ctx, network, net.JoinHostPort(ip.String(), port))
			if dialErr == nil {
				return conn, nil
			}
			lastErr = dialErr
		}
		return nil, lastErr
	}
	transport.ResponseHeaderTimeout = responseHeaderTimeout
	rt := &safeRoundTripper{
		base:            transport,
		allowLoopback:   allowLoopback,
		restrictDefault: restrictDefault,
		selectProxy:     selectProxy,
	}
	return &http.Client{Transport: rt, CheckRedirect: SafeRedirectPolicy}
}

const (
	githubReleases      = "https://github.com/LFenX/lg-monitor/releases"
	DefaultReleasesAPI  = "https://api.github.com/repos/LFenX/lg-monitor/releases?per_page=30"
	DefaultReleasesAtom = githubReleases + ".atom"
)

// DefaultFeed resolves the latest stable release through GitHub's public page without using the REST API.
const DefaultFeed = githubReleases + "/latest"

func isStableReleaseTag(tag string) bool {
	if len(tag) < 6 || tag[0] != 'v' {
		return false
	}
	rest := tag[1:]
	for part := 0; part < 3; part++ {
		var seg string
		if part < 2 {
			dot := strings.IndexByte(rest, '.')
			if dot <= 0 {
				return false
			}
			seg = rest[:dot]
			rest = rest[dot+1:]
		} else {
			if len(rest) == 0 {
				return false
			}
			seg = rest
		}
		if len(seg) > 1 && seg[0] == '0' {
			return false
		}
		for i := 0; i < len(seg); i++ {
			if seg[i] < '0' || seg[i] > '9' {
				return false
			}
		}
	}
	return true
}

// Release is a published version and the installer that brings a computer to it.
type Release struct {
	Version   string `json:"version"`
	Notes     string `json:"notes"`
	Page      string `json:"page"`
	Published string `json:"published"`
	File      string `json:"file"`
	URL       string `json:"-"`
	Size      int64  `json:"size"`
	SHA256    string `json:"-"`
}

type feedAsset struct {
	Name string `json:"name"`
	URL  string `json:"browser_download_url"`
	Size int64  `json:"size"`
}

type feed struct {
	Tag       string      `json:"tag_name"`
	Body      string      `json:"body"`
	Page      string      `json:"html_url"`
	Published string      `json:"published_at"`
	Draft     bool        `json:"draft"`
	Pre       bool        `json:"prerelease"`
	Assets    []feedAsset `json:"assets"`
}

func get(ctx context.Context, client *http.Client, address string, limit int64) ([]byte, error) {
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, address, nil)
	if err != nil {
		return nil, err
	}
	request.Header.Set("Accept", "application/vnd.github+json")
	request.Header.Set("User-Agent", "lgmon-updater")
	response, err := client.Do(request)
	if err != nil {
		return nil, fmt.Errorf("连不上发布页，请检查网络或代理：%w", err)
	}
	defer response.Body.Close()
	if response.StatusCode == http.StatusNotFound {
		return nil, errNoRelease
	}
	if response.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("发布页返回 HTTP %d", response.StatusCode)
	}
	return io.ReadAll(io.LimitReader(response.Body, limit))
}

var errNoRelease = errors.New("还没有发布过版本")

// ErrAssetMissing indicates the release exists and its tag was parsed, but it does not ship
// an installer or checksum entry for the requested platform (for example an older desktop-only
// release checked from an Android client).
var ErrAssetMissing = errors.New("当前发布不包含该平台的安装包")

// AssetMissingError carries the parsed release version alongside ErrAssetMissing so callers
// can ignore older releases that predate a platform's installer while keeping Release zero on error.
type AssetMissingError struct {
	Version string
	Message string
}

func (e *AssetMissingError) Error() string { return e.Message }
func (e *AssetMissingError) Unwrap() error { return ErrAssetMissing }

// Latest reads the newest release and its installer checksum. A custom JSON feed without a published
// release returns a zero Release and no error.
func Latest(ctx context.Context, client *http.Client, address string) (Release, error) {
	return latestFile(ctx, client, address, func(version string) string { return "lgmon-setup-" + version + ".exe" }, func(name, _ string) bool {
		return strings.HasPrefix(name, "lgmon-setup-") && strings.HasSuffix(strings.ToLower(name), ".exe")
	})
}

// LinuxAsset names the Linux build for an architecture (amd64, arm64). The name carries no version, so
// .../releases/latest/download/<name> always fetches the newest one.
func LinuxAsset(arch string) string { return "lgmon-linux-" + arch + ".tar.gz" }

// AndroidAsset names the universal signed Android APK for a published version.
func AndroidAsset(version string) string { return "lgmon-android-" + version + ".apk" }

// LatestAsset reads the newest release like Latest, but for the release file called name.
func LatestAsset(ctx context.Context, client *http.Client, address, name string) (Release, error) {
	return latestFile(ctx, client, address, func(string) string { return name }, func(asset, _ string) bool { return asset == name })
}

// LatestAndroid reads the newest release and checksum for the Android APK asset.
func LatestAndroid(ctx context.Context, client *http.Client, address string) (Release, error) {
	return latestFile(ctx, client, address, AndroidAsset, func(name, _ string) bool {
		return strings.HasPrefix(name, "lgmon-android-") && strings.HasSuffix(strings.ToLower(name), ".apk")
	})
}

// LatestForPlatform automatically routes to the matching release asset for the given OS and architecture:
// Windows uses the Inno installer (lgmon-setup-<version>.exe), Linux uses lgmon-linux-<arch>.tar.gz,
// and Android uses lgmon-android-<version>.apk.
func LatestForPlatform(ctx context.Context, client *http.Client, address, goos, goarch string) (Release, error) {
	switch goos {
	case "linux":
		return LatestAsset(ctx, client, address, LinuxAsset(goarch))
	case "android":
		return LatestAndroid(ctx, client, address)
	default:
		return Latest(ctx, client, address)
	}
}

func platformAssetSpec(goos, goarch string) (func(version string) string, func(name, version string) bool) {
	switch goos {
	case "linux":
		target := LinuxAsset(goarch)
		return func(string) string { return target }, func(name, _ string) bool { return name == target }
	case "android":
		return AndroidAsset, func(name, _ string) bool {
			return strings.HasPrefix(name, "lgmon-android-") && strings.HasSuffix(strings.ToLower(name), ".apk")
		}
	default:
		return func(version string) string { return "lgmon-setup-" + version + ".exe" }, func(name, _ string) bool {
			return strings.HasPrefix(name, "lgmon-setup-") && strings.HasSuffix(strings.ToLower(name), ".exe")
		}
	}
}

type atomFeed struct {
	Entries []struct {
		Title   string `xml:"title"`
		Updated string `xml:"updated"`
		Links   []struct {
			Href string `xml:"href,attr"`
		} `xml:"link"`
	} `xml:"entry"`
}

func feedToRelease(item feed, match func(name, version string) bool, allowLoopback bool) (Release, string, bool) {
	if item.Draft || item.Pre || !isStableReleaseTag(item.Tag) {
		return Release{}, "", false
	}
	version := strings.TrimPrefix(item.Tag, "v")
	release := Release{
		Version:   version,
		Notes:     strings.TrimSpace(item.Body),
		Published: item.Published,
	}
	if SafeURL(item.Page, allowLoopback) {
		release.Page = item.Page
	}
	sums := ""
	for _, asset := range item.Assets {
		if !SafeURL(asset.URL, allowLoopback) {
			continue
		}
		switch {
		case match(asset.Name, version):
			release.File, release.URL, release.Size = asset.Name, asset.URL, asset.Size
		case asset.Name == "SHA256SUMS":
			sums = asset.URL
		}
	}
	return release, sums, true
}

func parseCustomFeeds(data []byte) ([]feed, error) {
	trimmed := strings.TrimSpace(string(data))
	if trimmed == "" {
		return nil, nil
	}
	if strings.HasPrefix(trimmed, "[") {
		var list []feed
		if err := json.Unmarshal(data, &list); err != nil {
			return nil, fmt.Errorf("历史发布列表无法识别：%w", err)
		}
		return list, nil
	}
	var single feed
	if err := json.Unmarshal(data, &single); err != nil {
		return nil, fmt.Errorf("发布信息无法识别：%w", err)
	}
	return []feed{single}, nil
}

func historyFromAtom(ctx context.Context, client *http.Client, goos string, fileFor func(string) string, limit int) ([]Release, error) {
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, DefaultReleasesAtom, nil)
	if err != nil {
		return nil, err
	}
	request.Header.Set("Accept", "application/atom+xml, application/xml")
	request.Header.Set("User-Agent", "lgmon-updater")
	response, err := client.Do(request)
	if err != nil {
		return nil, fmt.Errorf("连不上 GitHub 发布列表：%w", err)
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("GitHub 发布列表返回 HTTP %d", response.StatusCode)
	}
	data, err := io.ReadAll(io.LimitReader(response.Body, 2<<20))
	if err != nil {
		return nil, err
	}
	var parsed atomFeed
	if err := xml.Unmarshal(data, &parsed); err != nil {
		return nil, fmt.Errorf("解析 GitHub 发布列表失败：%w", err)
	}
	out := make([]Release, 0, min(limit, len(parsed.Entries)))
	seen := map[string]bool{}
	for _, entry := range parsed.Entries {
		page := ""
		for _, link := range entry.Links {
			if strings.HasPrefix(link.Href, githubReleases+"/tag/") {
				page = link.Href
				break
			}
		}
		tag, ok := strings.CutPrefix(page, githubReleases+"/tag/")
		if !ok || !isStableReleaseTag(tag) {
			continue
		}
		ver := strings.TrimPrefix(tag, "v")
		if seen[ver] {
			continue
		}
		seen[ver] = true
		file := fileFor(ver)
		dlURL := ""
		// Every published release ships the Windows installer; non-Windows assets (Android APK / Linux tarball)
		// are only synthesized when confirmed via the REST API so Atom fallback never advertises 404 downloads.
		if goos == "" || goos == "windows" {
			dlURL = githubReleases + "/download/" + tag + "/" + file
		}
		out = append(out, Release{
			Version:   ver,
			Page:      page,
			Published: entry.Updated,
			File:      file,
			URL:       dlURL,
		})
		if len(out) >= limit {
			break
		}
	}
	return out, nil
}

// HistoryForPlatform fetches recent stable releases for the given platform, sorted newest first.
// For the default GitHub feed it queries the REST releases list and falls back to the rate-limit-free
// releases.atom feed when GitHub API rate limiting occurs.
func HistoryForPlatform(ctx context.Context, client *http.Client, address, goos, goarch string, limit int) ([]Release, error) {
	if limit <= 0 || limit > 50 {
		limit = 30
	}
	fileFor, match := platformAssetSpec(goos, goarch)
	var items []feed
	if address == DefaultFeed {
		// Bound the primary REST API lookup so an unresponsive API still leaves time for the Atom fallback.
		apiCtx, apiCancel := context.WithTimeout(ctx, 10*time.Second)
		data, err := get(apiCtx, client, DefaultReleasesAPI, 6<<20)
		apiCancel()
		if err != nil {
			// Fall back to GitHub's public Atom feed if REST API is rate-limited or unreachable.
			atomList, atomErr := historyFromAtom(ctx, client, goos, fileFor, limit)
			if atomErr == nil && len(atomList) > 0 {
				sort.SliceStable(atomList, func(i, j int) bool { return Newer(atomList[i].Version, atomList[j].Version) })
				return atomList, nil
			}
			return nil, err
		}
		if err := json.Unmarshal(data, &items); err != nil {
			return nil, fmt.Errorf("历史发布列表无法识别：%w", err)
		}
	} else {
		data, err := get(ctx, client, address, 6<<20)
		if errors.Is(err, errNoRelease) {
			return nil, nil
		}
		if err != nil {
			return nil, err
		}
		parsed, err := parseCustomFeeds(data)
		if err != nil {
			return nil, err
		}
		items = parsed
	}
	allowLoopback := address != DefaultFeed && isLoopbackURL(address)
	out := make([]Release, 0, min(limit, len(items)))
	seen := map[string]bool{}
	for _, item := range items {
		rel, _, ok := feedToRelease(item, match, allowLoopback)
		if !ok || seen[rel.Version] {
			continue
		}
		seen[rel.Version] = true
		out = append(out, rel)
		if len(out) >= limit {
			break
		}
	}
	sort.SliceStable(out, func(i, j int) bool { return Newer(out[i].Version, out[j].Version) })
	return out, nil
}

// ReleaseForVersion resolves a specific published version and verifies its SHA256SUMS entry for the platform.
func ReleaseForVersion(ctx context.Context, client *http.Client, address, targetVersion, goos, goarch string) (Release, error) {
	_, _, _, clean, ok := ParseStableVersion(targetVersion)
	if !ok {
		return Release{}, fmt.Errorf("无效的目标版本号：%s", targetVersion)
	}
	fileFor, match := platformAssetSpec(goos, goarch)
	tag := "v" + clean
	if address == DefaultFeed {
		file := fileFor(clean)
		assets := githubReleases + "/download/" + tag + "/"
		release := Release{
			Version: clean,
			Page:    githubReleases + "/tag/" + tag,
			File:    file,
			URL:     assets + file,
		}
		return withChecksum(ctx, client, release, assets+"SHA256SUMS")
	}
	data, err := get(ctx, client, address, 6<<20)
	if err != nil {
		return Release{}, err
	}
	items, err := parseCustomFeeds(data)
	if err != nil {
		return Release{}, err
	}
	allowLoopback := isLoopbackURL(address)
	for _, item := range items {
		rel, sums, valid := feedToRelease(item, match, allowLoopback)
		if !valid || rel.Version != clean {
			continue
		}
		if rel.URL == "" || sums == "" {
			return Release{}, &AssetMissingError{
				Version: rel.Version,
				Message: fmt.Sprintf("版本 %s 缺少 %s 或校验文件", rel.Version, fileFor(rel.Version)),
			}
		}
		return withChecksum(ctx, client, rel, sums)
	}
	return Release{}, fmt.Errorf("找不到历史版本 %s", clean)
}

func latestFile(ctx context.Context, client *http.Client, address string, fileFor func(version string) string, match func(name, version string) bool) (Release, error) {
	if address == DefaultFeed {
		return latestFromPublicPage(ctx, client, fileFor)
	}
	data, err := get(ctx, client, address, 4<<20)
	if errors.Is(err, errNoRelease) {
		return Release{}, nil
	}
	if err != nil {
		return Release{}, err
	}
	items, err := parseCustomFeeds(data)
	if err != nil {
		return Release{}, err
	}
	allowLoopback := isLoopbackURL(address)
	var (
		release Release
		sums    string
		found   bool
	)
	for _, item := range items {
		candidate, candidateSums, ok := feedToRelease(item, match, allowLoopback)
		if !ok {
			continue
		}
		if !found || Newer(candidate.Version, release.Version) {
			release, sums, found = candidate, candidateSums, true
		}
	}
	if !found {
		return Release{}, nil
	}
	if release.URL == "" || sums == "" {
		return Release{}, &AssetMissingError{
			Version: release.Version,
			Message: fmt.Sprintf("版本 %s 缺少 %s 或校验文件", release.Version, fileFor(release.Version)),
		}
	}
	return withChecksum(ctx, client, release, sums)
}

func latestFromPublicPage(ctx context.Context, client *http.Client, fileFor func(string) string) (Release, error) {
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, DefaultFeed, nil)
	if err != nil {
		return Release{}, err
	}
	request.Header.Set("User-Agent", "lgmon-updater")
	pageClient := *client
	pageClient.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	response, err := pageClient.Do(request)
	if err != nil {
		return Release{}, fmt.Errorf("连不上 GitHub 公开发布页：%w", err)
	}
	defer response.Body.Close()
	_, _ = io.Copy(io.Discard, io.LimitReader(response.Body, 4096))
	if response.StatusCode < 300 || response.StatusCode >= 400 {
		return Release{}, fmt.Errorf("GitHub 公开发布页返回 HTTP %d", response.StatusCode)
	}
	location, err := response.Location()
	if err != nil {
		return Release{}, fmt.Errorf("无法读取 GitHub 公开发布页的版本链接：%w", err)
	}
	page := location.String()
	tag, ok := strings.CutPrefix(page, githubReleases+"/tag/")
	if !ok || !isStableReleaseTag(tag) {
		return Release{}, fmt.Errorf("GitHub 公开发布页未指向有效的正式版本")
	}
	version := strings.TrimPrefix(tag, "v")
	file := fileFor(version)
	assets := githubReleases + "/download/" + tag + "/"
	release := Release{Version: version, Page: page, File: file, URL: assets + file}
	return withChecksum(ctx, client, release, assets+"SHA256SUMS")
}

func withChecksum(ctx context.Context, client *http.Client, release Release, sums string) (Release, error) {
	data, err := get(ctx, client, sums, 64<<10)
	if errors.Is(err, errNoRelease) {
		return Release{}, fmt.Errorf("版本 %s 缺少校验文件", release.Version)
	}
	if err != nil {
		return Release{}, err
	}
	release.SHA256 = checksum(string(data), release.File)
	if release.SHA256 == "" {
		return Release{}, &AssetMissingError{
			Version: release.Version,
			Message: fmt.Sprintf("校验文件里没有 %s", release.File),
		}
	}
	return release, nil
}

// checksum finds name's SHA-256 in a sha256sum-style list ("<hex>  <name>" per line).
func checksum(list, name string) string {
	scanner := bufio.NewScanner(strings.NewReader(list))
	for scanner.Scan() {
		fields := strings.Fields(scanner.Text())
		if len(fields) == 2 && strings.TrimPrefix(fields[1], "*") == name && len(fields[0]) == 64 {
			if _, err := hex.DecodeString(fields[0]); err == nil {
				return strings.ToLower(fields[0])
			}
		}
	}
	return ""
}

var (
	// stallTimeout and maxDownloadBytes are variables so tests can override them without waiting or allocating.
	stallTimeout     = time.Minute
	maxDownloadBytes = int64(512 << 20)
	errStalled       = errors.New("一直没有收到数据")
)

// Download saves the release's installer into dir and checks it against the published SHA-256. A file already
// there with the right checksum is used as it is; anything that does not match is deleted.
func Download(ctx context.Context, client *http.Client, release Release, dir string, progress func(done, total int64)) (string, error) {
	if release.File == "" || release.File == "." || release.File == ".." ||
		strings.ContainsAny(release.File, "/\\:") || filepath.Base(release.File) != release.File ||
		release.SHA256 == "" || !SafeURL(release.URL, true) {
		return "", fmt.Errorf("这个版本没有可下载的安装器")
	}
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return "", fmt.Errorf("创建下载目录失败：%w", err)
	}
	target := filepath.Join(dir, release.File)
	if sum, err := fileSum(target); err == nil && sum == release.SHA256 {
		// Refresh mtime on cache hit so background housekeeping's age grace period protects active rollbacks.
		now := time.Now()
		_ = os.Chtimes(target, now, now)
		return target, nil
	}
	// A connection that stays open without delivering anything would otherwise hold the update for good.
	ctx, cancel := context.WithCancelCause(ctx)
	defer cancel(nil)
	stall := time.AfterFunc(stallTimeout, func() { cancel(errStalled) })
	defer stall.Stop()
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, release.URL, nil)
	if err != nil {
		return "", err
	}
	request.Header.Set("User-Agent", "lgmon-updater")
	response, err := client.Do(request)
	if err != nil {
		if errors.Is(context.Cause(ctx), errStalled) {
			err = errStalled
		}
		return "", fmt.Errorf("下载更新失败，请检查网络或代理：%w", err)
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		return "", fmt.Errorf("下载更新失败：HTTP %d", response.StatusCode)
	}
	if maxDownloadBytes > 0 && response.ContentLength > maxDownloadBytes {
		return "", fmt.Errorf("下载的安装包体积超过安全上限，已中止")
	}
	total := response.ContentLength
	if total <= 0 {
		total = release.Size
	}
	file, err := os.CreateTemp(dir, release.File+".*.part")
	if err != nil {
		return "", fmt.Errorf("保存更新失败：%w", err)
	}
	partial := file.Name()
	_ = file.Chmod(0o600)
	hash := sha256.New()
	var done int64
	last := time.Time{}
	buffer := make([]byte, 64<<10)
	for {
		n, readErr := response.Body.Read(buffer)
		if n > 0 {
			stall.Reset(stallTimeout)
			if maxDownloadBytes > 0 && done+int64(n) > maxDownloadBytes {
				file.Close()
				os.Remove(partial)
				return "", fmt.Errorf("下载的安装包体积超过安全上限，已中止")
			}
			if _, err := file.Write(buffer[:n]); err != nil {
				file.Close()
				os.Remove(partial)
				return "", fmt.Errorf("保存更新失败：%w", err)
			}
			hash.Write(buffer[:n])
			done += int64(n)
			if progress != nil && time.Since(last) > 150*time.Millisecond {
				last = time.Now()
				progress(done, total)
			}
		}
		if readErr == io.EOF {
			break
		}
		if readErr != nil {
			file.Close()
			os.Remove(partial)
			if errors.Is(context.Cause(ctx), errStalled) {
				readErr = errStalled
			}
			return "", fmt.Errorf("下载中断了，请重试：%w", readErr)
		}
	}
	if err := file.Close(); err != nil {
		os.Remove(partial)
		return "", fmt.Errorf("保存更新失败：%w", err)
	}
	if got := hex.EncodeToString(hash.Sum(nil)); got != release.SHA256 {
		os.Remove(partial)
		return "", fmt.Errorf("下载的安装器和发布的校验值不一致，已经删掉，请重试")
	}
	if progress != nil {
		progress(done, total)
	}
	// If this attempt was superseded/canceled right at EOF, discard the partial without replacing or pruning active files.
	if err := ctx.Err(); err != nil {
		_ = os.Remove(partial)
		return "", err
	}
	var renameErr error
	for attempt := 0; attempt < 4; attempt++ {
		if renameErr = os.Rename(partial, target); renameErr == nil {
			break
		}
		if attempt < 3 {
			time.Sleep(time.Duration(attempt+1) * 100 * time.Millisecond)
		}
	}
	if renameErr != nil {
		_ = os.Remove(partial)
		return "", fmt.Errorf("保存更新失败：%w", renameErr)
	}
	return target, nil
}

// PruneInstallers removes superseded lgmon-setup-*.exe files and stale .part downloads from dir.
// When keepFile is non-empty, every other lgmon-setup-*.exe is removed; otherwise installers whose
// version is not newer than currentVersion (when currentVersion is a dotted version) are removed.
func PruneInstallers(dir, keepFile, currentVersion string) (int, int64) {
	return pruneInstallers(dir, keepFile, currentVersion, time.Now(), 0)
}

// PruneInstallersOlderThan prunes superseded installers like PruneInstallers, but skips .exe files
// whose ModTime is newer than minAge so recently downloaded or cache-hit rollback installers are
// never deleted by background housekeeping.
func PruneInstallersOlderThan(dir, currentVersion string, now time.Time, minAge time.Duration) (int, int64) {
	return pruneInstallers(dir, "", currentVersion, now, minAge)
}

func pruneInstallers(dir, keepFile, currentVersion string, now time.Time, minExeAge time.Duration) (int, int64) {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return 0, 0
	}
	var removed int
	var freed int64
	for _, entry := range entries {
		if entry.IsDir() {
			continue
		}
		name := entry.Name()
		lower := strings.ToLower(name)
		full := filepath.Join(dir, name)
		info, infoErr := entry.Info()
		if strings.HasSuffix(lower, ".part") {
			if infoErr == nil && now.Sub(info.ModTime()) > time.Hour {
				if os.Remove(full) == nil {
					removed++
					freed += info.Size()
				}
			}
			continue
		}
		if !strings.HasPrefix(lower, "lgmon-setup-") || !strings.HasSuffix(lower, ".exe") {
			continue
		}
		if keepFile != "" {
			if strings.EqualFold(name, keepFile) {
				continue
			}
		} else if currentVersion != "" && currentVersion != "dev" {
			ver := strings.TrimSuffix(strings.TrimPrefix(lower, "lgmon-setup-"), ".exe")
			if Newer(ver, currentVersion) {
				continue
			}
			if minExeAge > 0 && (infoErr != nil || now.Sub(info.ModTime()) < minExeAge) {
				continue
			}
		} else {
			continue
		}
		if os.Remove(full) == nil {
			removed++
			if infoErr == nil {
				freed += info.Size()
			}
		}
	}
	return removed, freed
}

func fileSum(path string) (string, error) {
	file, err := os.Open(path)
	if err != nil {
		return "", err
	}
	defer file.Close()
	hash := sha256.New()
	if _, err := io.Copy(hash, file); err != nil {
		return "", err
	}
	return hex.EncodeToString(hash.Sum(nil)), nil
}
