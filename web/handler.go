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

type indexedAsset struct {
	fsPath        string
	precompressed bool
	contentType   string
	compressible  bool
	etagPlain     string
	etagGzip      string
	raw           []byte
}

type indexVariantKey struct {
	token string
	scope string
	guest bool
}

type cachedIndexVariant struct {
	plain []byte
	gz    []byte
}

type handler struct {
	files        fs.FS
	err          error
	session      Session
	webSession   WebSession
	indexBefore  []byte
	indexAfter   []byte
	indexRaw     []byte
	indexHasMark bool
	indexMu      sync.RWMutex
	indexCache   map[indexVariantKey]cachedIndexVariant
	assetIndex   map[string]indexedAsset
	gzipCache    sync.Map // asset path -> []byte (gzipped)
	plainCache   sync.Map // asset path -> []byte (gunzipped precompressed fallback)
	etagCache    sync.Map // asset path -> string (quoted ETag)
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
	out, ok := gzipBytes(raw)
	if !ok {
		h.gzipCache.Store(name, []byte(nil))
		return nil, false
	}
	h.gzipCache.Store(name, out)
	return out, true
}

func initHandler(files fs.FS, err error, session Session, webSession WebSession) *handler {
	h := &handler{files: files, err: err, session: session, webSession: webSession}
	if err != nil || files == nil {
		return h
	}
	if raw, readErr := fs.ReadFile(files, "index.html"); readErr == nil {
		h.indexRaw = raw
		marker := []byte("<!--LGMON_BOOTSTRAP-->")
		if before, after, found := bytes.Cut(raw, marker); found {
			h.indexBefore = before
			h.indexAfter = after
			h.indexHasMark = true
		}
	}
	// Pre-index embedded assets once at startup to eliminate per-request failing fs.Stat calls and
	// allow If-None-Match 304 responses without reading asset bytes.
	index := make(map[string]indexedAsset)
	_ = fs.WalkDir(files, "assets", func(p string, d fs.DirEntry, walkErr error) error {
		if walkErr != nil || d.IsDir() {
			return nil
		}
		raw, readErr := fs.ReadFile(files, p)
		if readErr != nil {
			return nil
		}
		sum := sha256.Sum256(raw)
		hexSum := hex.EncodeToString(sum[:10])
		if strings.HasSuffix(strings.ToLower(p), ".gz") {
			logical := p[:len(p)-3]
			if compressibleAsset(logical) {
				if _, exists := index[logical]; !exists {
					index[logical] = indexedAsset{
						fsPath:        p,
						precompressed: true,
						contentType:   assetContentType(logical),
						compressible:  true,
						etagPlain:     `"` + hexSum + `"`,
						etagGzip:      `"` + hexSum + `-gz"`,
						raw:           raw,
					}
				}
			}
			return nil
		}
		comp := compressibleAsset(p)
		etagGZ := `"` + hexSum + `"`
		if comp && len(raw) >= 1024 {
			etagGZ = `"` + hexSum + `-gz"`
		}
		index[p] = indexedAsset{
			fsPath:        p,
			precompressed: false,
			contentType:   assetContentType(p),
			compressible:  comp,
			etagPlain:     `"` + hexSum + `"`,
			etagGzip:      etagGZ,
			raw:           raw,
		}
		return nil
	})
	if len(index) > 0 {
		h.assetIndex = index
	}
	return h
}

func NewHandler(session Session) http.Handler {
	files, err := assets()
	return initHandler(files, err, session, nil)
}

func NewHandlerWithWebSession(session WebSession) http.Handler {
	files, err := assets()
	return initHandler(files, err, nil, session)
}

func (h *handler) renderIndexVariant(key indexVariantKey) (cachedIndexVariant, bool) {
	h.indexMu.RLock()
	if cached, ok := h.indexCache[key]; ok {
		h.indexMu.RUnlock()
		return cached, true
	}
	h.indexMu.RUnlock()

	bootstrap := struct {
		Token string `json:"token"`
		Scope string `json:"scope"`
		Guest bool   `json:"guest,omitempty"`
	}{
		Token: key.token,
		Scope: key.scope,
		Guest: key.guest,
	}
	var data []byte
	if h.indexHasMark {
		encoded, _ := json.Marshal(bootstrap)
		const openTag = `<script id="lgmon-session" type="application/json">`
		const closeTag = `</script>`
		data = make([]byte, 0, len(h.indexBefore)+len(openTag)+len(encoded)+len(closeTag)+len(h.indexAfter))
		data = append(data, h.indexBefore...)
		data = append(data, openTag...)
		data = append(data, encoded...)
		data = append(data, closeTag...)
		data = append(data, h.indexAfter...)
	} else {
		raw := h.indexRaw
		if len(raw) == 0 {
			var readErr error
			raw, readErr = fs.ReadFile(h.files, "index.html")
			if readErr != nil {
				return cachedIndexVariant{}, false
			}
		}
		encoded, _ := json.Marshal(bootstrap)
		data = bytes.Replace(raw, []byte("<!--LGMON_BOOTSTRAP-->"), append(append([]byte(`<script id="lgmon-session" type="application/json">`), encoded...), []byte("</script>")...), 1)
	}
	gz, _ := gzipBytes(data)
	variant := cachedIndexVariant{plain: data, gz: gz}

	h.indexMu.Lock()
	if h.indexCache == nil {
		h.indexCache = make(map[indexVariantKey]cachedIndexVariant, 4)
	} else if len(h.indexCache) >= 16 {
		clear(h.indexCache)
	}
	h.indexCache[key] = variant
	h.indexMu.Unlock()
	return variant, true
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
		var key indexVariantKey
		if h.webSession != nil {
			token, local, guest, err := h.webSession(r)
			if err != nil {
				http.Error(w, "无法读取本机网页会话", http.StatusForbidden)
				return
			}
			if local {
				key.token, key.scope = token, "read"
			} else if guest {
				key.token, key.scope, key.guest = token, "read", true
			}
		} else if h.session != nil {
			token, local, err := h.session(r)
			if err != nil {
				http.Error(w, "无法读取本机网页会话", http.StatusForbidden)
				return
			}
			if local {
				key.token, key.scope = token, "read"
			}
		}
		variant, ok := h.renderIndexVariant(key)
		if !ok {
			http.NotFound(w, r)
			return
		}
		data := variant.plain
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.Header().Add("Vary", "Accept-Encoding")
		if len(variant.gz) > 0 && acceptsGzip(r) {
			w.Header().Set("Content-Encoding", "gzip")
			data = variant.gz
		}
		w.Header().Set("Content-Length", strconv.Itoa(len(data)))
		if r.Method != http.MethodHead {
			_, _ = w.Write(data)
		}
		return
	}

	// Fast path using startup-indexed asset metadata (encoding-distinct ETags, zero-read 304, and cached asset bytes).
	if meta, indexed := h.assetIndex[name]; indexed {
		if meta.contentType != "" {
			w.Header().Set("Content-Type", meta.contentType)
		}
		if strings.HasPrefix(name, "assets/boot-") {
			w.Header().Set("Cache-Control", "no-cache")
		} else {
			w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
		}
		wantGzip := meta.compressible && acceptsGzip(r)
		etag := meta.etagPlain
		if wantGzip {
			etag = meta.etagGzip
		}
		w.Header().Set("ETag", etag)
		if meta.compressible {
			w.Header().Add("Vary", "Accept-Encoding")
		}
		if etagMatches(r.Header.Get("If-None-Match"), etag) {
			w.WriteHeader(http.StatusNotModified)
			return
		}
		data := meta.raw
		if data == nil {
			var readErr error
			data, readErr = fs.ReadFile(h.files, meta.fsPath)
			if readErr != nil {
				http.NotFound(w, r)
				return
			}
		}
		if meta.compressible {
			if meta.precompressed {
				if wantGzip {
					w.Header().Set("Content-Encoding", "gzip")
				} else if cachedPlain, ok := h.plainCache.Load(name); ok {
					data = cachedPlain.([]byte)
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
					h.plainCache.Store(name, plain)
					data = plain
				}
			} else if wantGzip {
				if gz, ok := h.gzippedAsset(name, data); ok {
					w.Header().Set("Content-Encoding", "gzip")
					data = gz
				}
			}
		}
		w.Header().Set("Content-Length", strconv.Itoa(len(data)))
		if r.Method != http.MethodHead {
			_, _ = w.Write(data)
		}
		return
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
	} else if compressibleAsset(name) {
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
	if ct := assetContentType(name); ct != "" {
		w.Header().Set("Content-Type", ct)
	}
	if strings.HasPrefix(name, "assets/boot-") {
		w.Header().Set("Cache-Control", "no-cache")
	} else {
		w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
	}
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
	w.Header().Set("Content-Length", strconv.Itoa(len(data)))
	if r.Method != http.MethodHead {
		_, _ = w.Write(data)
	}
}
