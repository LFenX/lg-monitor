// Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor

package web

import (
	"bytes"
	"compress/gzip"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"io"
	"io/fs"
	"mime"
	"net/http"
	"path"
	"strconv"
	"strings"
	"sync"
)

type Session func(*http.Request) (string, bool, error)

// WebSession resolves either the local owner session or a read-only LAN visitor session.
type WebSession func(*http.Request) (token string, local bool, guest bool, err error)

type handler struct {
	files      fs.FS
	err        error
	session    Session
	webSession WebSession
	gzipCache  sync.Map // asset path -> []byte (gzipped)
	etagCache  sync.Map // asset path -> string (quoted ETag)
}

var webGzipPool = sync.Pool{
	New: func() any {
		w, _ := gzip.NewWriterLevel(io.Discard, gzip.BestSpeed)
		return w
	},
}

func gzipBytes(raw []byte) ([]byte, bool) {
	if len(raw) < 1024 {
		return nil, false
	}
	var buf bytes.Buffer
	gz := webGzipPool.Get().(*gzip.Writer)
	gz.Reset(&buf)
	_, werr := gz.Write(raw)
	cerr := gz.Close()
	gz.Reset(io.Discard)
	webGzipPool.Put(gz)
	if werr != nil || cerr != nil || buf.Len() >= len(raw) {
		return nil, false
	}
	return buf.Bytes(), true
}

// assetContentType avoids Windows registry HKCR MIME overrides (e.g. ".js" -> "text/plain")
// which break ES modules under X-Content-Type-Options: nosniff.
func assetContentType(name string) string {
	switch strings.ToLower(path.Ext(name)) {
	case ".js", ".mjs":
		return "text/javascript; charset=utf-8"
	case ".css":
		return "text/css; charset=utf-8"
	case ".svg":
		return "image/svg+xml"
	case ".json":
		return "application/json; charset=utf-8"
	case ".html", ".htm":
		return "text/html; charset=utf-8"
	case ".png":
		return "image/png"
	case ".jpg", ".jpeg":
		return "image/jpeg"
	case ".gif":
		return "image/gif"
	case ".webp":
		return "image/webp"
	case ".ico":
		return "image/x-icon"
	case ".woff2":
		return "font/woff2"
	case ".woff":
		return "font/woff"
	case ".wasm":
		return "application/wasm"
	case ".txt":
		return "text/plain; charset=utf-8"
	}
	return mime.TypeByExtension(path.Ext(name))
}

func (h *handler) assetETag(name string, payload []byte) string {
	if cached, ok := h.etagCache.Load(name); ok {
		return cached.(string)
	}
	sum := sha256.Sum256(payload)
	tag := `"` + hex.EncodeToString(sum[:10]) + `"`
	h.etagCache.Store(name, tag)
	return tag
}

func etagMatches(headerValue, etag string) bool {
	if headerValue == "" || etag == "" {
		return false
	}
	for _, part := range strings.Split(headerValue, ",") {
		candidate := strings.TrimSpace(part)
		if candidate == "*" || candidate == etag || strings.TrimPrefix(candidate, "W/") == etag {
			return true
		}
	}
	return false
}

func acceptsGzip(r *http.Request) bool {
	for _, part := range strings.Split(r.Header.Get("Accept-Encoding"), ",") {
		token, params, err := mime.ParseMediaType(strings.TrimSpace(part))
		if err != nil || token != "gzip" {
			continue
		}
		if q, exists := params["q"]; exists {
			quality, err := strconv.ParseFloat(q, 64)
			return err == nil && quality > 0 && quality <= 1
		}
		return true
	}
	return false
}

func compressibleAsset(name string) bool {
	switch strings.ToLower(path.Ext(name)) {
	case ".js", ".mjs", ".css", ".svg", ".json", ".txt", ".html":
		return true
	}
	return false
}

func (h *handler) gzippedAsset(name string, raw []byte) ([]byte, bool) {
	if len(raw) < 1024 || !compressibleAsset(name) {
		return nil, false
	}
	if cached, ok := h.gzipCache.Load(name); ok {
		out := cached.([]byte)
		return out, len(out) > 0
	}
	var buf bytes.Buffer
	gz, err := gzip.NewWriterLevel(&buf, gzip.BestSpeed)
	if err != nil {
		return nil, false
	}
	if _, err := gz.Write(raw); err != nil {
		return nil, false
	}
	if err := gz.Close(); err != nil {
		return nil, false
	}
	out := buf.Bytes()
	if len(out) >= len(raw) {
		h.gzipCache.Store(name, []byte(nil))
		return nil, false
	}
	h.gzipCache.Store(name, out)
	return out, true
}

func NewHandler(session Session) http.Handler {
	files, err := assets()
	return &handler{files: files, err: err, session: session}
}

func NewHandlerWithWebSession(session WebSession) http.Handler {
	files, err := assets()
	return &handler{files: files, err: err, webSession: session}
}

func (h *handler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("X-Frame-Options", "DENY")
	w.Header().Set("Referrer-Policy", "no-referrer")
	w.Header().Set("Content-Security-Policy", "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self'; frame-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'")
	w.Header().Set("Cache-Control", "no-store")
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		w.Header().Set("Allow", "GET, HEAD")
		http.Error(w, "网页只接受 GET 或 HEAD", http.StatusMethodNotAllowed)
		return
	}
	if serveHTMLFramework(w, r) {
		return
	}
	name := strings.TrimPrefix(r.URL.Path, "/")
	index := name == ""
	if !index && (!strings.HasPrefix(name, "assets/") || strings.HasSuffix(strings.ToLower(name), ".gz") || !fs.ValidPath(name) || path.Clean(name) != name) {
		http.NotFound(w, r)
		return
	}
	if h.err != nil {
		http.Error(w, h.err.Error(), http.StatusServiceUnavailable)
		return
	}
	if index {
		name = "index.html"
	}
	precompressed := false
	var data []byte
	if entry, err := fs.Stat(h.files, name); err == nil && !entry.IsDir() {
		read, readErr := fs.ReadFile(h.files, name)
		if readErr != nil {
			http.NotFound(w, r)
			return
		}
		data = read
	} else if !index && compressibleAsset(name) {
		gzName := name + ".gz"
		gzEntry, gzErr := fs.Stat(h.files, gzName)
		if gzErr != nil || gzEntry.IsDir() {
			http.NotFound(w, r)
			return
		}
		read, readErr := fs.ReadFile(h.files, gzName)
		if readErr != nil {
			http.NotFound(w, r)
			return
		}
		data = read
		precompressed = true
	} else {
		http.NotFound(w, r)
		return
	}
	if index {
		bootstrap := struct {
			Token string `json:"token"`
			Scope string `json:"scope"`
			Guest bool   `json:"guest,omitempty"`
		}{}
		if h.webSession != nil {
			token, local, guest, err := h.webSession(r)
			if err != nil {
				http.Error(w, "无法读取本机网页会话", http.StatusForbidden)
				return
			}
			if local {
				bootstrap.Token, bootstrap.Scope = token, "read"
			} else if guest {
				bootstrap.Token, bootstrap.Scope, bootstrap.Guest = token, "read", true
			}
		} else if h.session != nil {
			token, local, err := h.session(r)
			if err != nil {
				http.Error(w, "无法读取本机网页会话", http.StatusForbidden)
				return
			}
			if local {
				bootstrap.Token, bootstrap.Scope = token, "read"
			}
		}
		encoded, _ := json.Marshal(bootstrap)
		data = bytes.Replace(data, []byte("<!--LGMON_BOOTSTRAP-->"), append(append([]byte(`<script id="lgmon-session" type="application/json">`), encoded...), []byte("</script>")...), 1)
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.Header().Add("Vary", "Accept-Encoding")
		if acceptsGzip(r) {
			if gz, ok := gzipBytes(data); ok {
				w.Header().Set("Content-Encoding", "gzip")
				data = gz
			}
		}
	} else {
		if ct := assetContentType(name); ct != "" {
			w.Header().Set("Content-Type", ct)
		}
		w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
		etag := h.assetETag(name, data)
		w.Header().Set("ETag", etag)
		if compressibleAsset(name) {
			w.Header().Add("Vary", "Accept-Encoding")
		}
		if etagMatches(r.Header.Get("If-None-Match"), etag) {
			w.WriteHeader(http.StatusNotModified)
			return
		}
		if compressibleAsset(name) {
			if precompressed {
				if acceptsGzip(r) {
					w.Header().Set("Content-Encoding", "gzip")
				} else {
					zr, err := gzip.NewReader(bytes.NewReader(data))
					if err != nil {
						http.Error(w, "静态资源解压失败", http.StatusInternalServerError)
						return
					}
					plain, err := io.ReadAll(zr)
					_ = zr.Close()
					if err != nil {
						http.Error(w, "静态资源解压失败", http.StatusInternalServerError)
						return
					}
					data = plain
				}
			} else if acceptsGzip(r) {
				if gz, ok := h.gzippedAsset(name, data); ok {
					w.Header().Set("Content-Encoding", "gzip")
					data = gz
				}
			}
		}
	}
	w.Header().Set("Content-Length", strconv.Itoa(len(data)))
	if r.Method != http.MethodHead {
		_, _ = w.Write(data)
	}
}
