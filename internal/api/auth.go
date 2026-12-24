// Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor

package api

import (
	"bytes"
	"compress/gzip"
	"context"
	"crypto/rand"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"hash/fnv"
	"io"
	"log/slog"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/LFenX/lg-monitor/internal/secrets"
	"github.com/LFenX/lg-monitor/internal/store"
)

type Principal struct {
	Name    string `json:"name"`
	Scope   Scope  `json:"scope"`
	Local   bool   `json:"local,omitempty"`
	Guest   bool   `json:"guest,omitempty"`
	LANFull bool   `json:"-"`
}
type TokenLookup interface {
	FindToken(context.Context, [32]byte) (Principal, bool, error)
}
type TokenLookupFunc func(context.Context, [32]byte) (Principal, bool, error)

func (f TokenLookupFunc) FindToken(ctx context.Context, hash [32]byte) (Principal, bool, error) {
	return f(ctx, hash)
}

type principalKey struct{}

func CurrentPrincipal(ctx context.Context) (Principal, bool) {
	principal, ok := ctx.Value(principalKey{}).(Principal)
	return principal, ok
}

// WithPrincipal attaches a Principal to ctx (used by tests and internal callers).
func WithPrincipal(ctx context.Context, principal Principal) context.Context {
	return context.WithValue(ctx, principalKey{}, principal)
}

type AuthOptions struct {
	LANKeys      LANKeyStore
	Tokens       TokenLookup
	Entropy      io.Reader
	Hosts        *HostPolicy
	Logger       *slog.Logger
	Now          func() time.Time
	KeyProtector func() (secrets.Protector, error)
}
type Authenticator struct {
	keyProtector    func() (secrets.Protector, error)
	lanKeys         LANKeyStore
	lanKeyMu        sync.RWMutex
	lanKeyCached    store.LANWebKey
	lanKeyCachedAt  time.Time
	lanKeyValid     bool
	lanKeyGen       atomic.Uint64
	lanKeyExpiresAt atomic.Int64
	sessionSecret   string
	now             func() time.Time
	tokens          TokenLookup
	local           Token
	guest           Token
	localScope      atomic.Value
	lanWeb          atomic.Bool
	hosts           atomic.Pointer[HostPolicy]
	visitors        *VisitorTracker
	logger          *slog.Logger
}

func NewAuthenticator(opts AuthOptions) (*Authenticator, error) {
	if opts.Tokens == nil || opts.Hosts == nil {
		return nil, fmt.Errorf("HTTP API 认证需要令牌查询接口和主机白名单")
	}
	local, err := NewToken(ScopeRead, "local-browser", opts.Entropy)
	if err != nil {
		return nil, err
	}
	guest, err := NewToken(ScopeRead, "lan-visitor", rand.Reader)
	if err != nil {
		return nil, err
	}
	if opts.Logger == nil {
		opts.Logger = slog.Default()
	}
	if opts.Now == nil {
		opts.Now = time.Now
	}
	protector := opts.KeyProtector
	if protector == nil {
		protector = secrets.MachineProtector
	}
	auth := &Authenticator{keyProtector: protector, lanKeys: opts.LANKeys, sessionSecret: rand.Text(), now: opts.Now, tokens: opts.Tokens, local: local, guest: guest, visitors: newVisitorTracker(opts.Now), logger: opts.Logger}
	auth.lanKeyExpiresAt.Store(-1)
	auth.localScope.Store(ScopeRead)
	auth.hosts.Store(opts.Hosts)
	return auth, nil
}

// SetLANWeb toggles browser access from private LAN / Tailscale peers.
func (a *Authenticator) SetLANWeb(enabled bool) { a.lanWeb.Store(enabled) }

func (a *Authenticator) LANWeb() bool { return a.lanWeb.Load() }

// Visitors lists active LAN peers currently viewing the dashboard.
func (a *Authenticator) Visitors() []LANVisitor { return a.visitors.List() }

func (a *Authenticator) EnterGuestStream(ip string) func() { return a.visitors.EnterStream(ip) }

// SetLocalScope decides what the page opened on this computer may do. It never grants admin:
// settings, secrets and team membership always need a token someone created on purpose.
func (a *Authenticator) SetLocalScope(scope Scope) error {
	if scope != ScopeRead && scope != ScopeConfig {
		return fmt.Errorf("本机网页权限只能是 read 或 config")
	}
	a.localScope.Store(scope)
	return nil
}

func (a *Authenticator) LocalScope() Scope { return a.localScope.Load().(Scope) }

func (a *Authenticator) SetHosts(policy *HostPolicy) error {
	if policy == nil {
		return fmt.Errorf("HTTP 主机白名单不能为空")
	}
	a.hosts.Store(policy)
	return nil
}

func (a *Authenticator) CheckHost(r *http.Request) error {
	if a.LANWeb() {
		return a.hosts.Load().CheckAllowingPrivateLAN(r)
	}
	return a.hosts.Load().Check(r)
}

var apiGzipPool = sync.Pool{
	New: func() any {
		w, _ := gzip.NewWriterLevel(io.Discard, gzip.BestSpeed)
		return w
	},
}

var apiBufPool = sync.Pool{
	New: func() any {
		return new(bytes.Buffer)
	},
}

func getAPIBuf() *bytes.Buffer {
	buf := apiBufPool.Get().(*bytes.Buffer)
	buf.Reset()
	return buf
}

func putAPIBuf(buf *bytes.Buffer) {
	// Cap pooled buffer size so an occasional large query does not pin multi-MiB slices forever.
	if buf.Cap() > 256*1024 {
		return
	}
	buf.Reset()
	apiBufPool.Put(buf)
}

// acceptsGzip parses Accept-Encoding without mime.ParseMediaType allocations on every request.
func acceptsGzip(r *http.Request) bool {
	if r == nil {
		return false
	}
	header := r.Header.Get("Accept-Encoding")
	if header == "" {
		return false
	}
	for len(header) > 0 {
		var part string
		if idx := strings.IndexByte(header, ','); idx >= 0 {
			part = header[:idx]
			header = header[idx+1:]
		} else {
			part = header
			header = ""
		}
		part = strings.TrimSpace(part)
		if part == "" {
			continue
		}
		coding := part
		params := ""
		if semi := strings.IndexByte(part, ';'); semi >= 0 {
			coding = strings.TrimSpace(part[:semi])
			params = part[semi+1:]
		}
		if !strings.EqualFold(coding, "gzip") {
			continue
		}
		if params == "" {
			return true
		}
		for len(params) > 0 {
			var p string
			if idx := strings.IndexByte(params, ';'); idx >= 0 {
				p = params[:idx]
				params = params[idx+1:]
			} else {
				p = params
				params = ""
			}
			p = strings.TrimSpace(p)
			if eq := strings.IndexByte(p, '='); eq >= 0 && strings.EqualFold(strings.TrimSpace(p[:eq]), "q") {
				q, err := strconv.ParseFloat(strings.TrimSpace(p[eq+1:]), 64)
				return err == nil && q > 0 && q <= 1
			}
		}
		return true
	}
	return false
}

func weakETag(payload []byte) string {
	h := fnv.New64a()
	_, _ = h.Write(payload)
	var sum [8]byte
	s := h.Sum(sum[:0])
	return `W/"` + hex.EncodeToString(s) + `"`
}

func etagMatchesHeader(headerValue, etag string) bool {
	if headerValue == "" || etag == "" {
		return false
	}
	bare := strings.TrimPrefix(etag, "W/")
	for len(headerValue) > 0 {
		var part string
		if idx := strings.IndexByte(headerValue, ','); idx >= 0 {
			part = headerValue[:idx]
			headerValue = headerValue[idx+1:]
		} else {
			part = headerValue
			headerValue = ""
		}
		c := strings.TrimSpace(part)
		if c == "*" || c == etag || strings.TrimPrefix(c, "W/") == bare {
			return true
		}
	}
	return false
}

func canConditionalGET(r *http.Request, status int) bool {
	if r == nil || r.Method != http.MethodGet || status != http.StatusOK {
		return false
	}
	p := r.URL.Path
	// Credential and session endpoints must remain strictly Cache-Control: no-store.
	return p != "/api/v1/session" && !strings.HasPrefix(p, "/api/v1/lan/access-key")
}

// PrecomputedETag attaches a revision-backed weak ETag to an API response so writeJSONForRequest
// can emit the ETag and short-circuit 304 Not Modified without hashing the marshaled JSON body.
type PrecomputedETag struct {
	ETag  string
	Value any
}

// NotModified signals that the caller's If-None-Match already matched ETag and no body needs encoding.
type NotModified struct {
	ETag string
}

// CheckETag checks whether request.IfNoneMatch already satisfies etag for revision-backed GET endpoints.
func CheckETag(r Request, etag string) (NotModified, bool) {
	if etag != "" && etagMatchesHeader(r.IfNoneMatch, etag) {
		return NotModified{ETag: etag}, true
	}
	return NotModified{}, false
}

func skipAutoETagWithoutINM(r *http.Request) bool {
	if r == nil || r.Header.Get("If-None-Match") != "" {
		return false
	}
	p := r.URL.Path
	return p == "/api/v1/metrics" || strings.HasSuffix(p, "/history")
}

func writeJSON(w http.ResponseWriter, status int, value any) {
	writeJSONForRequest(w, nil, status, value)
}

func writeJSONForRequest(w http.ResponseWriter, r *http.Request, status int, value any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	// Keep Cache-Control: no-store so sensitive telemetry is never written to browser disk caches,
	// while still emitting weak ETags and answering If-None-Match with 304 Not Modified for in-memory clients.
	w.Header().Set("Cache-Control", "no-store")
	conditional := canConditionalGET(r, status)
	compressible := r != nil && (r.Method == http.MethodGet || r.Method == http.MethodPost || r.Method == http.MethodPut)
	if compressible {
		w.Header().Add("Vary", "Accept-Encoding")
	}
	if nm, ok := value.(NotModified); ok {
		if nm.ETag != "" {
			w.Header().Set("ETag", nm.ETag)
		}
		w.WriteHeader(http.StatusNotModified)
		return
	}
	preETag := ""
	if pe, ok := value.(PrecomputedETag); ok {
		preETag = pe.ETag
		value = pe.Value
	}
	if conditional && preETag != "" {
		w.Header().Set("ETag", preETag)
		if etagMatchesHeader(r.Header.Get("If-None-Match"), preETag) {
			w.WriteHeader(http.StatusNotModified)
			return
		}
	}
	needAutoETag := conditional && preETag == "" && !skipAutoETagWithoutINM(r)
	wantGzip := compressible && acceptsGzip(r)
	if needAutoETag || wantGzip {
		raw := getAPIBuf()
		defer putAPIBuf(raw)
		if err := json.NewEncoder(raw).Encode(value); err == nil {
			payload := raw.Bytes()
			if needAutoETag && len(payload) >= 2 {
				etag := weakETag(payload)
				w.Header().Set("ETag", etag)
				if etagMatchesHeader(r.Header.Get("If-None-Match"), etag) {
					w.WriteHeader(http.StatusNotModified)
					return
				}
			}
			if wantGzip && len(payload) >= 1024 {
				compressed := getAPIBuf()
				defer putAPIBuf(compressed)
				gz := apiGzipPool.Get().(*gzip.Writer)
				gz.Reset(compressed)
				_, werr := gz.Write(payload)
				cerr := gz.Close()
				gz.Reset(io.Discard)
				apiGzipPool.Put(gz)
				if werr == nil && cerr == nil && compressed.Len() < len(payload) {
					w.Header().Set("Content-Encoding", "gzip")
					w.Header().Set("Content-Length", strconv.Itoa(compressed.Len()))
					w.WriteHeader(status)
					_, _ = w.Write(compressed.Bytes())
					return
				}
			}
			w.Header().Set("Content-Length", strconv.Itoa(len(payload)))
			w.WriteHeader(status)
			_, _ = w.Write(payload)
			return
		}
	}
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(value)
}
func writeError(w http.ResponseWriter, status int, code, message string) {
	writeJSON(w, status, map[string]any{"error": map[string]string{"code": code, "message": message}})
}
func (a *Authenticator) unauthorized(w http.ResponseWriter) {
	w.Header().Set("WWW-Authenticate", `Bearer realm="lgmon"`)
	writeError(w, 401, "unauthorized", "请提供有效的访问令牌")
}

func (a *Authenticator) LocalSession(r *http.Request) (string, bool, error) {
	if err := a.CheckHost(r); err != nil {
		return "", false, err
	}
	if !localRequest(r) {
		return "", false, nil
	}
	return a.local.Value, true, nil
}

// WebSession returns the browser bootstrap session: local owner on loopback, or read-only guest on LAN when enabled.
func (a *Authenticator) WebSession(r *http.Request) (token string, local bool, guest bool, err error) {
	if err := a.CheckHost(r); err != nil {
		return "", false, false, err
	}
	if localRequest(r) {
		return a.local.Value, true, false, nil
	}
	if a.LANWeb() {
		if ip, ok := lanVisitorRequest(r); ok {
			a.visitors.Touch(ip)
			return a.guest.Value, false, true, nil
		}
	}
	return "", false, false, nil
}

func (a *Authenticator) authenticate(r *http.Request) (Principal, bool, error) {
	values := r.Header.Values("Authorization")
	if len(values) != 1 {
		return Principal{}, false, nil
	}
	fields := strings.Fields(values[0])
	if len(fields) != 2 || !strings.EqualFold(fields[0], "Bearer") || len(fields[1]) > 512 {
		return Principal{}, false, nil
	}
	if strings.HasPrefix(fields[1], lanSessionPrefix) {
		return a.authenticateLANSession(r, fields[1])
	}
	hash := TokenHash(fields[1])
	if subtle.ConstantTimeCompare(hash[:], a.local.Digest[:]) == 1 {
		if !localRequest(r) {
			return Principal{}, false, nil
		}
		return Principal{Name: "local-browser", Scope: a.LocalScope(), Local: true}, true, nil
	}
	if subtle.ConstantTimeCompare(hash[:], a.guest.Digest[:]) == 1 {
		if !a.LANWeb() {
			return Principal{}, false, nil
		}
		if _, ok := lanVisitorRequest(r); !ok {
			return Principal{}, false, nil
		}
		// The bootstrap bearer always remains read-only, even after another tab unlocks.
		return Principal{Name: "lan-visitor", Scope: ScopeRead, Local: false, Guest: true}, true, nil
	}
	principal, found, err := a.tokens.FindToken(r.Context(), hash)
	return principal, found && principal.Scope.Valid(), err
}

type statusWriter struct {
	http.ResponseWriter
	status int
}

func (w *statusWriter) WriteHeader(status int) {
	if w.status == 0 {
		w.status = status
		w.ResponseWriter.WriteHeader(status)
	}
}
func (w *statusWriter) Write(value []byte) (int, error) {
	if w.status == 0 {
		w.WriteHeader(200)
	}
	return w.ResponseWriter.Write(value)
}
func (w *statusWriter) Unwrap() http.ResponseWriter {
	return w.ResponseWriter
}
func (w *statusWriter) Flush() {
	if flusher, ok := w.ResponseWriter.(http.Flusher); ok {
		flusher.Flush()
	}
}

func (a *Authenticator) Protect(minimum Scope, next http.Handler) (http.Handler, error) {
	if !minimum.Valid() || next == nil {
		return nil, fmt.Errorf("HTTP 路由必须声明 read/config/admin 最低权限并提供处理器")
	}
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		name := ""
		if minimum != ScopeRead {
			tracked := &statusWriter{ResponseWriter: w}
			w = tracked
			defer func() {
				status := tracked.status
				if status == 0 {
					status = 200
				}
				a.logger.Info("API privileged request", "tokenName", name, "method", r.Method, "path", r.URL.Path, "status", status)
			}()
		}
		w.Header().Set("Cache-Control", "no-store")
		if err := a.CheckHost(r); err != nil {
			writeError(w, 403, "forbidden_host", err.Error())
			return
		}
		principal, found, err := a.authenticate(r)
		if err != nil {
			a.logger.Error("API token lookup failed", "error", err)
			writeError(w, 500, "internal_error", "读取访问令牌失败，请检查服务日志")
			return
		}
		if !found {
			a.unauthorized(w)
			return
		}
		name = principal.Name
		w.Header().Set("X-Lgmon-Scope", string(principal.Scope))
		if principal.Guest {
			w.Header().Set("X-Lgmon-Guest", "1")
		}
		if principal.Guest || principal.LANFull {
			if ip, ok := lanVisitorRequest(r); ok {
				a.visitors.Touch(ip)
			}
		}
		if !principal.Scope.Allows(minimum) {
			writeError(w, 403, "insufficient_scope", fmt.Sprintf("这个操作需要 %s 权限，当前令牌只有 %s。请以管理员身份运行 lgmon token create --scope %s", minimum, principal.Scope, minimum))
			return
		}
		next.ServeHTTP(w, r.WithContext(context.WithValue(r.Context(), principalKey{}, principal)))
	}), nil
}
