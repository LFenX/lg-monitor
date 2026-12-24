// Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor

package api

import (
	"container/list"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"net/http"
	"strconv"
	"strings"
	"sync"

	"github.com/LFenX/lg-monitor/internal/profile"
)

const avatarRegistryMax = 256

type avatarBlob struct {
	contentType string
	data        []byte
}

type avatarEntry struct {
	hash string
	blob avatarBlob
}

type avatarRegistry struct {
	mu    sync.Mutex
	items map[string]*list.Element
	lru   list.List // front = most recently used, back = least recently used
}

var defaultAvatars = &avatarRegistry{items: map[string]*list.Element{}}

// RegisterAvatar decodes a validated data:image/...;base64,... avatar into the content-addressed
// immutable avatar cache and returns its stable URL path (/api/v1/avatars/{hash}).
func RegisterAvatar(dataURL string) (string, bool) {
	if !strings.HasPrefix(dataURL, "data:image/") {
		return "", false
	}
	if err := profile.CheckAvatar(dataURL); err != nil {
		return "", false
	}
	kind, encoded, ok := strings.Cut(strings.TrimPrefix(dataURL, "data:"), ";base64,")
	if !ok || encoded == "" {
		return "", false
	}
	raw, err := base64.StdEncoding.DecodeString(encoded)
	if err != nil || len(raw) == 0 {
		return "", false
	}
	sum := sha256.Sum256(raw)
	hash := hex.EncodeToString(sum[:16])
	defaultAvatars.put(hash, avatarBlob{contentType: kind, data: raw})
	return "/api/v1/avatars/" + hash, true
}

// LookupAvatar returns the stored MIME type and bytes for a content-addressed avatar hash,
// promoting the accessed entry in LRU order so active avatars are not evicted by remote churn.
func LookupAvatar(hash string) (string, []byte, bool) {
	if !validAvatarHash(hash) {
		return "", nil, false
	}
	blob, ok := defaultAvatars.get(hash)
	if !ok {
		return "", nil, false
	}
	return blob.contentType, blob.data, true
}

func (r *avatarRegistry) get(hash string) (avatarBlob, bool) {
	r.mu.Lock()
	defer r.mu.Unlock()
	el, ok := r.items[hash]
	if !ok {
		return avatarBlob{}, false
	}
	r.lru.MoveToFront(el)
	return el.Value.(avatarEntry).blob, true
}

func (r *avatarRegistry) put(hash string, blob avatarBlob) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if el, exists := r.items[hash]; exists {
		r.lru.MoveToFront(el)
		return
	}
	if r.lru.Len() >= avatarRegistryMax {
		if oldest := r.lru.Back(); oldest != nil {
			r.lru.Remove(oldest)
			delete(r.items, oldest.Value.(avatarEntry).hash)
		}
	}
	el := r.lru.PushFront(avatarEntry{hash: hash, blob: blob})
	r.items[hash] = el
}

func validAvatarHash(hash string) bool {
	if len(hash) != 32 {
		return false
	}
	for i := 0; i < len(hash); i++ {
		c := hash[i]
		if !((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f')) {
			return false
		}
	}
	return true
}

func (s *Server) serveAvatar(w http.ResponseWriter, r *http.Request) {
	if err := s.options.Auth.CheckHost(r); err != nil {
		writeError(w, 403, "forbidden_host", err.Error())
		return
	}
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		w.Header().Set("Allow", "GET, HEAD")
		writeError(w, 405, "method_not_allowed", "此接口只支持 GET 或 HEAD")
		return
	}
	hash := r.PathValue("hash")
	contentType, data, ok := LookupAvatar(hash)
	if !ok {
		writeError(w, 404, "avatar_not_found", "头像不存在")
		return
	}
	etag := `"` + hash + `"`
	w.Header().Set("Content-Type", contentType)
	w.Header().Set("Cache-Control", "private, max-age=31536000, immutable")
	w.Header().Set("ETag", etag)
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Content-Security-Policy", "default-src 'none'; sandbox")
	if etagMatchesHeader(r.Header.Get("If-None-Match"), etag) {
		w.WriteHeader(http.StatusNotModified)
		return
	}
	w.Header().Set("Content-Length", strconv.Itoa(len(data)))
	w.WriteHeader(http.StatusOK)
	if r.Method != http.MethodHead {
		_, _ = w.Write(data)
	}
}
