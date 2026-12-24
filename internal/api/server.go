// Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor

package api

import (
	"bytes"
	"compress/gzip"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"maps"
	"net/http"
	"net/url"
	"path"
	"regexp"
	"runtime/debug"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/LFenX/lg-monitor/internal/config"
	"github.com/LFenX/lg-monitor/internal/provenance"
	"github.com/LFenX/lg-monitor/internal/store"
)

const MaxRequestBody = 1024 * 1024
const MaxValidationRequestBody = 25 * MaxRequestBody

type Request struct {
	Params      map[string]string
	Query       url.Values
	Body        []byte
	ContentType string
	IfNoneMatch string
	// Via is "mcp" when the call arrived through an MCP tool rather than the web page or CLI.
	Via string
	// Agent is the agent behind an MCP call, when its MCP server said who it is.
	Agent AgentClient
}

// AssistantFunc runs one assistant turn with tools bound to the asking page's session and reports progress through emit.
type AssistantFunc func(ctx context.Context, input AssistantInput, tools AssistantToolbox, emit func(event string, data any) error) error

type Action func(context.Context, Request) (any, error)

type Fault struct {
	Status        int
	Code, Message string
	Cause         error
}

func (e *Fault) Error() string { return e.Message }
func (e *Fault) Unwrap() error { return e.Cause }

func DecodeBody(body []byte, value any) error {
	trimmed := bytes.TrimSpace(body)
	if len(trimmed) == 0 || trimmed[0] != '{' {
		return &Fault{400, "invalid_request", "请求体必须是符合接口格式的 JSON 对象", nil}
	}
	decoder := json.NewDecoder(bytes.NewReader(body))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(value); err != nil {
		return &Fault{400, "invalid_request", "请求体必须是符合接口格式的 JSON 对象", err}
	}
	if err := decoder.Decode(new(any)); err != io.EOF {
		return &Fault{400, "invalid_request", "请求体只能包含一个 JSON 对象", err}
	}
	return nil
}

type ServerOptions struct {
	Version string
	Auth    *Authenticator
	// JobKeys lets batch jobs report with keys of their own; nil accepts only API tokens.
	JobKeys        JobKeys
	Actions        map[Operation]Action
	Broker         *Broker
	Now            func() time.Time
	Logger         *slog.Logger
	StreamClock    StreamClock
	Frontend       http.Handler
	Assistant      AssistantFunc
	LangFile       string
	AppearanceFile string
	// StatsFile keeps the last GitHub download counts the visitor bar showed; empty keeps them in memory only.
	StatsFile string
}

type Server struct {
	options       ServerOptions
	mux           *http.ServeMux
	routes        []Route
	defaultRoutes bool
	specOnce      sync.Once
	specBuilt     *prebuiltOpenAPI
	specErr       error
	replay        chan struct{}
	// approvals holds 波西米亚's proposed steps waiting for the person, keyed by an id sent only to the asking page.
	approvals sync.Map
	// questions holds 波西米亚's interactive question cards waiting for the person's reply.
	questions sync.Map
	runs      *assistantRunManager
	// mcpClients maps a token name to the agent that last initialized MCP over HTTP with it.
	mcpClients   sync.Map
	downloads    latestDownloadCache
	ghStats      githubStatsCache
	uiLang       *uiLangStore
	uiAppearance *uiAppearanceStore
}

func NewServer(opts ServerOptions) (*Server, error) {
	return newServerWithDefault(opts, Routes(), true)
}

func newServer(opts ServerOptions, routes []Route) (*Server, error) {
	return newServerWithDefault(opts, routes, false)
}

func newServerWithDefault(opts ServerOptions, routes []Route, isDefault bool) (*Server, error) {
	if opts.Auth == nil || opts.Broker == nil || opts.Now == nil {
		return nil, fmt.Errorf("HTTP API 需要认证、实时事件和时钟依赖")
	}
	if opts.Logger == nil {
		opts.Logger = slog.Default()
	}
	if opts.StreamClock == nil {
		opts.StreamClock = nativeStreamClock{}
	}
	opts.Actions = maps.Clone(opts.Actions)
	s := &Server{options: opts, mux: http.NewServeMux(), routes: slices.Clone(routes), defaultRoutes: isDefault, replay: make(chan struct{}, 1), runs: newAssistantRunManager(opts.Now, opts.Logger), downloads: latestDownloadCache{now: opts.Now}, ghStats: githubStatsCache{now: opts.Now, file: opts.StatsFile, current: opts.Version}, uiLang: newUILangStore(opts.LangFile), uiAppearance: newUIAppearanceStore(opts.AppearanceFile)}
	s.ghStats.onLatest = s.downloads.seed
	groups := map[string]map[string]http.Handler{}
	ids := map[Operation]bool{}
	for _, route := range routes {
		if route.ID == "" || ids[route.ID] || !route.Scope.Valid() || route.Path == "" || !slices.Contains([]string{"GET", "POST", "PUT", "DELETE"}, route.Method) {
			return nil, fmt.Errorf("HTTP 路由 %s 必须有唯一编号、有效方法和最低权限", route.ID)
		}
		ids[route.ID] = true
		if !isLANKeyOperation(route.ID) && route.ID != OpenAPI && route.ID != Stream && route.ID != AssistantChat && route.ID != AssistantConfirmStep && route.ID != AssistantAnswerQuestion && route.ID != AssistantRunEvents && route.ID != AssistantRunCancel && route.ID != AssistantRunSteer && route.ID != RevealPages && route.ID != ListLANVisitors && opts.Actions[route.ID] == nil {
			return nil, fmt.Errorf("HTTP 路由 %s 缺少处理器", route.ID)
		}
		protected, err := opts.Auth.Protect(route.Scope, s.handle(route))
		if err != nil {
			return nil, err
		}
		if route.ID == ReportJobEvents {
			protected = s.jobKeyAuth(s.handle(route), protected)
		}
		if groups[route.Path] == nil {
			groups[route.Path] = map[string]http.Handler{}
		}
		if groups[route.Path][route.Method] != nil {
			return nil, fmt.Errorf("HTTP 路由 %s 重复注册", route.Path)
		}
		groups[route.Path][route.Method] = protected
	}
	for pattern, methods := range groups {
		s.mux.HandleFunc(pattern, func(w http.ResponseWriter, r *http.Request) {
			if handler := methods[r.Method]; handler != nil {
				handler.ServeHTTP(w, r)
				return
			}
			allowed := make([]string, 0, len(methods))
			for method := range methods {
				allowed = append(allowed, method)
			}
			slices.Sort(allowed)
			if err := opts.Auth.CheckHost(r); err != nil {
				writeError(w, 403, "forbidden_host", err.Error())
				return
			}
			w.Header().Set("Allow", strings.Join(allowed, ", "))
			writeError(w, 405, "method_not_allowed", "此接口不支持该请求方法")
		})
	}
	if err := s.registerMCP(); err != nil {
		return nil, err
	}
	s.mux.HandleFunc("/api/v1/session", func(w http.ResponseWriter, r *http.Request) {
		token, local, err := opts.Auth.LocalSession(r)
		if err != nil || !local {
			writeError(w, 403, "local_only", "会话接口只允许无代理的回环地址和本机 Host")
			return
		}
		if r.Method != http.MethodGet {
			w.Header().Set("Allow", "GET")
			writeError(w, 405, "method_not_allowed", "此接口只支持 GET")
			return
		}
		w.Header().Set("X-Lgmon-Scope", string(ScopeRead))
		writeJSON(w, 200, SessionResult{Token: token, Scope: ScopeRead})
	})
	uiLangHandler, err := opts.Auth.Protect(ScopeRead, http.HandlerFunc(s.handleUILang))
	if err != nil {
		return nil, err
	}
	s.mux.Handle("/api/v1/ui/lang", uiLangHandler)
	uiAppearanceHandler, err := opts.Auth.Protect(ScopeRead, http.HandlerFunc(s.handleUIAppearance))
	if err != nil {
		return nil, err
	}
	s.mux.Handle("/api/v1/ui/appearance", uiAppearanceHandler)
	s.mux.HandleFunc("/api/v1/download/latest", func(w http.ResponseWriter, r *http.Request) {
		if err := opts.Auth.CheckHost(r); err != nil {
			writeError(w, 403, "forbidden_host", err.Error())
			return
		}
		if r.Method != http.MethodGet && r.Method != http.MethodHead {
			w.Header().Set("Allow", "GET, HEAD")
			writeError(w, 405, "method_not_allowed", "此接口只支持 GET 或 HEAD")
			return
		}
		w.Header().Set("Cache-Control", "no-store")
		target := s.downloads.resolve(r.Context())
		q := r.URL.Query()
		osParam := strings.ToLower(strings.TrimSpace(q.Get("os")))
		if osParam == "" {
			ua := strings.ToLower(r.Header.Get("User-Agent"))
			switch {
			case strings.Contains(ua, "android"):
				osParam = "android"
			case strings.Contains(ua, "linux") && !strings.Contains(ua, "windows"):
				osParam = "linux"
			}
		}
		if osParam == "linux" {
			arch := strings.ToLower(strings.TrimSpace(q.Get("arch")))
			if arch != "arm64" {
				arch = "amd64"
			}
			asset := "lgmon-linux-" + arch + ".tar.gz"
			if strings.EqualFold(q.Get("kind"), "script") {
				asset = "install.sh"
			}
			if strings.HasPrefix(target, githubRepoPage+"/releases/download/") {
				p := strings.TrimPrefix(target, githubRepoPage+"/releases/download/")
				if tag, _, ok := strings.Cut(p, "/"); ok {
					target = githubRepoPage + "/releases/download/" + url.PathEscape(tag) + "/" + asset
				}
			} else {
				target = githubRepoPage + "/releases/latest/download/" + asset
			}
		} else if osParam == "android" {
			if strings.HasPrefix(target, githubRepoPage+"/releases/download/") {
				p := strings.TrimPrefix(target, githubRepoPage+"/releases/download/")
				if tag, _, ok := strings.Cut(p, "/"); ok {
					ver := strings.TrimPrefix(tag, "v")
					target = githubRepoPage + "/releases/download/" + url.PathEscape(tag) + "/lgmon-android-" + url.PathEscape(ver) + ".apk"
				}
			} else {
				target = latestReleasePage
			}
		} else {
			channel := q.Get("channel")
			if channel == "guest" || channel == "web-update" {
				if strings.HasPrefix(target, githubRepoPage+"/releases/download/") {
					p := strings.TrimPrefix(target, githubRepoPage+"/releases/download/")
					tag, _, ok := strings.Cut(p, "/")
					if ok {
						target = "https://license.lfen.ink/download/" + channel + "/" + url.PathEscape(tag)
					}
				}
			}
		}
		http.Redirect(w, r, target, http.StatusFound)
	})
	s.mux.HandleFunc("/api/v1/download/stats", func(w http.ResponseWriter, r *http.Request) {
		if err := opts.Auth.CheckHost(r); err != nil {
			writeError(w, 403, "forbidden_host", err.Error())
			return
		}
		if r.Method != http.MethodGet {
			w.Header().Set("Allow", "GET")
			writeError(w, 405, "method_not_allowed", "此接口只支持 GET")
			return
		}
		w.Header().Set("Cache-Control", "no-store")
		writeJSONForRequest(w, r, 200, s.ghStats.get(r.Context()))
	})
	s.mux.HandleFunc("/api/v1/avatars/{hash}", s.serveAvatar)
	s.mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		if err := opts.Auth.CheckHost(r); err != nil {
			writeError(w, 403, "forbidden_host", err.Error())
			return
		}
		if opts.Frontend != nil && !strings.HasPrefix(r.URL.Path, "/api/") && r.URL.Path != "/api" {
			opts.Frontend.ServeHTTP(w, r)
			return
		}
		writeError(w, 404, "not_found", "接口不存在，请查看 /api/v1/openapi.json")
	})
	return s, nil
}

func (s *Server) Close() {
	if s != nil && s.runs != nil {
		s.runs.Close()
	}
}

func (s *Server) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	w.Header().Set(provenance.HeaderKey, provenance.HeaderValue)
	if r.URL.Path != path.Clean(r.URL.Path) {
		if err := s.options.Auth.CheckHost(r); err != nil {
			writeError(w, 403, "forbidden_host", err.Error())
			return
		}
		writeError(w, 400, "invalid_path", "请求路径不能包含多余斜杠或相对路径")
		return
	}
	s.mux.ServeHTTP(w, r)
}

func (s *Server) serveOpenAPI(w http.ResponseWriter, r *http.Request) {
	s.specOnce.Do(func() {
		if s.defaultRoutes {
			s.specBuilt, s.specErr = defaultOpenAPICache()
		} else {
			s.specBuilt, s.specErr = buildPrebuiltOpenAPI(s.routes)
		}
	})
	if s.specErr != nil || s.specBuilt == nil {
		s.failure(w, OpenAPI, s.specErr)
		return
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Cache-Control", "private, no-cache")
	w.Header().Add("Vary", "Accept-Encoding")
	w.Header().Set("ETag", s.specBuilt.etag)
	if etagMatchesHeader(r.Header.Get("If-None-Match"), s.specBuilt.etag) {
		w.WriteHeader(http.StatusNotModified)
		return
	}
	payload := s.specBuilt.plain
	if len(s.specBuilt.gz) > 0 && acceptsGzip(r) {
		w.Header().Set("Content-Encoding", "gzip")
		payload = s.specBuilt.gz
	}
	w.Header().Set("Content-Length", strconv.Itoa(len(payload)))
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(payload)
}

func (s *Server) handle(route Route) http.Handler {
	var pathParams []string
	for _, field := range strings.Split(route.Path, "/") {
		if strings.HasPrefix(field, "{") {
			pathParams = append(pathParams, strings.Trim(field, "{}"))
		}
	}
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		defer func() {
			if rec := recover(); rec != nil {
				stack := string(debug.Stack())
				if len(stack) > 4096 {
					stack = stack[:4096]
				}
				s.options.Logger.Error("API handler panicked", "operation", route.ID, "panic", fmt.Sprint(rec), "stack", stack)
				writeError(w, 500, "internal_error", "接口执行失败，请检查服务日志")
			}
		}()
		if route.ID == OpenAPI {
			s.serveOpenAPI(w, r)
			return
		}
		if route.ID == Stream {
			s.stream(w, r)
			return
		}
		request := Request{Params: make(map[string]string, len(pathParams)), Query: r.URL.Query(), ContentType: r.Header.Get("Content-Type"), IfNoneMatch: r.Header.Get("If-None-Match"), Via: r.Header.Get("X-Lgmon-Via"), Agent: agentFromHeader(r.Header)}
		for _, name := range pathParams {
			request.Params[name] = r.PathValue(name)
		}
		if r.Body != nil {
			var err error
			limit := int64(MaxRequestBody)
			if route.ID == ValidateConfig {
				limit = MaxValidationRequestBody
			}
			request.Body, err = io.ReadAll(http.MaxBytesReader(w, r.Body, limit))
			if err != nil {
				var sizeError *http.MaxBytesError
				if errors.As(err, &sizeError) {
					writeError(w, 413, "request_too_large", fmt.Sprintf("请求体不能超过 %d MiB", limit/MaxRequestBody))
				} else {
					writeError(w, 400, "invalid_body", "读取请求体失败，请重新发送完整请求")
				}
				return
			}
		}
		if isLANKeyOperation(route.ID) {
			result, err := s.options.Auth.lanKeyOperation(r, route.ID, request.Body)
			if err != nil {
				s.failure(w, route.ID, err)
				return
			}
			writeJSONForRequest(w, r, 200, result)
			return
		}
		if route.ID == TestRule {
			select {
			case s.replay <- struct{}{}:
				defer func() { <-s.replay }()
			default:
				writeError(w, 429, "replay_busy", "已有规则回放正在运行，请稍后重试")
				return
			}
		}
		if route.ID == AssistantChat {
			s.assistant(w, r, request)
			return
		}
		if route.ID == AssistantRunEvents {
			s.assistantRunEvents(w, r, request)
			return
		}
		if route.ID == AssistantRunCancel {
			s.assistantRunCancel(w, r, request)
			return
		}
		if route.ID == AssistantRunSteer {
			s.assistantRunSteer(w, r, request)
			return
		}
		if route.ID == AssistantConfirmStep {
			s.assistantDecide(w, r, request)
			return
		}
		if route.ID == AssistantAnswerQuestion {
			s.assistantAnswerQuestion(w, r, request)
			return
		}
		if route.ID == RevealPages {
			s.reveal(w, r, request, localRequest(r))
			return
		}
		if route.ID == ListLANVisitors {
			principal, _ := CurrentPrincipal(r.Context())
			if principal.Guest {
				writeJSONForRequest(w, r, 200, []LANVisitor{})
				return
			}
			writeJSONForRequest(w, r, 200, s.options.Auth.Visitors())
			return
		}
		result, err := s.options.Actions[route.ID](r.Context(), request)
		if err != nil {
			s.failure(w, route.ID, err)
			return
		}
		if route.ID == PrometheusMetrics {
			snapshot, ok := result.(store.ExportMetricSnapshot)
			if !ok {
				s.failure(w, route.ID, &Fault{Status: 503, Code: "metrics_unavailable", Message: "指标快照尚未就绪"})
				return
			}
			data, err := EncodePrometheus(snapshot)
			if err != nil {
				s.failure(w, route.ID, &Fault{Status: 503, Code: "metrics_unavailable", Message: "指标快照无法导出，请检查配置、数据范围和日志", Cause: err})
				return
			}
			w.Header().Set("Content-Type", PrometheusContentType)
			w.Header().Set("Cache-Control", "no-store")
			w.Header().Set("X-Content-Type-Options", "nosniff")
			w.Header().Add("Vary", "Accept-Encoding")
			if len(data) >= 1024 && acceptsGzip(r) {
				var compressed bytes.Buffer
				gz := apiGzipPool.Get().(*gzip.Writer)
				gz.Reset(&compressed)
				_, werr := gz.Write(data)
				cerr := gz.Close()
				gz.Reset(io.Discard)
				apiGzipPool.Put(gz)
				if werr == nil && cerr == nil && compressed.Len() < len(data) {
					w.Header().Set("Content-Encoding", "gzip")
					w.Header().Set("Content-Length", strconv.Itoa(compressed.Len()))
					w.WriteHeader(http.StatusOK)
					_, _ = w.Write(compressed.Bytes())
					return
				}
			}
			w.Header().Set("Content-Length", strconv.Itoa(len(data)))
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write(data)
			return
		}
		if route.ID == GetAssistant {
			if st, ok := result.(AssistantStatus); ok {
				if principal, has := CurrentPrincipal(r.Context()); !has || !principal.Guest {
					if active := s.runs.Active(); active != nil {
						st.ActiveRunID = active.id
					}
				}
				result = st
			}
		}
		if route.ID == PutNotificationPause || route.ID == DeleteNotificationPause {
			if err := s.options.Broker.Publish("pause", result); err != nil {
				s.options.Logger.Warn("Pause event publication failed")
			}
		}
		writeJSONForRequest(w, r, 200, result)
	})
}

func (s *Server) failure(w http.ResponseWriter, operation Operation, err error) {
	var fault *Fault
	if errors.As(err, &fault) && fault.Status >= 400 && fault.Status <= 599 && fault.Code != "" {
		if fault.Status == 429 && fault.Code == "notification_rate_limited" {
			w.Header().Set("Retry-After", "10")
		}
		if fault.Status == 429 && (fault.Code == "process_rate_limited" || fault.Code == "service_switch_rate_limited") {
			w.Header().Set("Retry-After", "2")
		}
		var issues config.Errors
		if errors.As(err, &issues) {
			writeJSON(w, fault.Status, map[string]any{"error": map[string]any{"code": fault.Code, "message": fault.Message, "issues": issues}})
			return
		}
		writeError(w, fault.Status, fault.Code, fault.Message)
		return
	}
	// The page says "check the service log", so the log has to say what went wrong.
	s.options.Logger.Error("API operation failed", "operation", operation, "error", logError(err))
	writeError(w, 500, "internal_error", "接口执行失败，请检查服务日志")
}

var bearerToken = regexp.MustCompile(`(?i)bearer\s+\S+`)

// logError keeps an internal error short and drops anything that looks like a credential.
func logError(err error) string {
	text := bearerToken.ReplaceAllString(err.Error(), "Bearer …")
	if runes := []rune(text); len(runes) > 300 {
		text = string(runes[:300]) + "…"
	}
	return text
}
