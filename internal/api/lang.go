// Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor

package api

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"strconv"
	"strings"
	"sync"
	"time"
)

type uiLangStore struct {
	mu      sync.RWMutex
	lang    string
	version int64
	file    string
}

func normalizeUILang(value string) string {
	clean := strings.ToLower(strings.TrimSpace(strings.ReplaceAll(value, "_", "-")))
	if clean == "en" || strings.HasPrefix(clean, "en-") {
		return "en"
	}
	return "zh"
}

func parseUILangStrict(value string) (string, bool) {
	clean := strings.ToLower(strings.TrimSpace(strings.ReplaceAll(value, "_", "-")))
	switch {
	case clean == "zh" || strings.HasPrefix(clean, "zh-"):
		return "zh", true
	case clean == "en" || strings.HasPrefix(clean, "en-"):
		return "en", true
	default:
		return "", false
	}
}

func newUILangStore(file string) *uiLangStore {
	store := &uiLangStore{lang: "zh", file: file}
	if file != "" {
		if raw, err := os.ReadFile(file); err == nil {
			trimmed := bytes.TrimSpace(raw)
			if len(trimmed) > 0 && trimmed[0] == '{' {
				var saved uiLangPayload
				if json.Unmarshal(trimmed, &saved) == nil {
					store.lang = normalizeUILang(saved.Lang)
					if saved.Version > 0 {
						store.version = saved.Version
					} else {
						store.version = 1
					}
					return store
				}
			}
			// Plain-text "zh" / "en" file (compatible with pre-v0.45.0 builds on rollback).
			if len(trimmed) > 0 {
				store.lang = normalizeUILang(string(trimmed))
				store.version = 1
				if verRaw, err := os.ReadFile(file + ".version"); err == nil {
					if parsedVer, err := strconv.ParseInt(strings.TrimSpace(string(verRaw)), 10, 64); err == nil && parsedVer > 0 {
						store.version = parsedVer
					}
				}
			}
		}
	}
	return store
}

func (u *uiLangStore) get() (string, int64) {
	u.mu.RLock()
	defer u.mu.RUnlock()
	return u.lang, u.version
}

func (u *uiLangStore) set(lang string, now func() time.Time, onCommit func(uiLangPayload)) (uiLangPayload, error) {
	clean, ok := parseUILangStrict(lang)
	if !ok {
		return uiLangPayload{}, uiValidationError{msg: fmt.Sprintf("不支持的界面语言：%s", lang)}
	}
	u.mu.Lock()
	defer u.mu.Unlock()
	ts := int64(0)
	if now != nil {
		ts = now().UnixMilli()
	}
	if ts <= u.version {
		ts = u.version + 1
	}
	committed := uiLangPayload{Lang: clean, Version: ts}
	if u.file != "" {
		// Keep data/ui-lang plain text so rolling back to v0.44.1 preserves the user's language choice.
		if err := writeFileAtomicRetry(u.file, []byte(clean)); err != nil {
			return uiLangPayload{}, fmt.Errorf("persist ui lang: %w", err)
		}
		_ = writeFileAtomicRetry(u.file+".version", []byte(strconv.FormatInt(ts, 10)))
	}
	u.lang = clean
	u.version = ts
	if onCommit != nil {
		onCommit(committed)
	}
	return committed, nil
}

type uiLangPayload struct {
	Lang    string `json:"lang"`
	Version int64  `json:"version,omitempty"`
}

func (s *Server) handleUILang(w http.ResponseWriter, r *http.Request) {
	principal, hasPrincipal := CurrentPrincipal(r.Context())
	switch r.Method {
	case http.MethodGet:
		lang, ver := s.uiLang.get()
		writeJSONForRequest(w, r, 200, uiLangPayload{Lang: lang, Version: ver})
	case http.MethodPut:
		if hasPrincipal && principal.Guest {
			writeError(w, 403, "guest_read_only", "内网访客只读查看，不能修改本机界面语言")
			return
		}
		if hasPrincipal && !principal.Local && !principal.Scope.Allows(ScopeConfig) {
			writeError(w, 403, "insufficient_scope", "当前令牌只有只读权限，不能修改本机界面语言")
			return
		}
		body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 4096))
		if err != nil {
			writeError(w, 400, "invalid_body", "读取请求体失败")
			return
		}
		var payload uiLangPayload
		if err := DecodeBody(body, &payload); err != nil {
			var fault *Fault
			if ok := asFault(err, &fault); ok {
				writeError(w, fault.Status, fault.Code, fault.Message)
				return
			}
			writeError(w, 400, "invalid_request", err.Error())
			return
		}
		committed, err := s.uiLang.set(payload.Lang, s.options.Now, func(saved uiLangPayload) {
			_ = s.options.Broker.Publish("lang", saved)
		})
		if err != nil {
			var vErr uiValidationError
			if errors.As(err, &vErr) {
				writeError(w, 400, "invalid_lang", vErr.Error())
				return
			}
			writeError(w, 500, "storage_error", "保存界面语言失败，请检查数据目录权限")
			return
		}
		writeJSONForRequest(w, r, 200, committed)
	default:
		w.Header().Set("Allow", "GET, PUT")
		writeError(w, 405, "method_not_allowed", "此接口只支持 GET 或 PUT")
	}
}

func asFault(err error, target **Fault) bool {
	if fault, ok := err.(*Fault); ok {
		*target = fault
		return true
	}
	return false
}
