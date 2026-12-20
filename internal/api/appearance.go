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
	"path/filepath"
	"sync"
	"time"
)

const (
	maxUIAppearanceBytes = 256 << 10
	maxUIAppearanceDepth = 16
	maxUISchemesCount    = 30
)

type uiValidationError struct{ msg string }

func (e uiValidationError) Error() string { return e.msg }

func checkJSONDepth(raw []byte, maxDepth int) error {
	depth := 0
	inString := false
	escaped := false
	for _, b := range raw {
		if inString {
			if escaped {
				escaped = false
				continue
			}
			if b == '\\' {
				escaped = true
			} else if b == '"' {
				inString = false
			}
			continue
		}
		switch b {
		case '"':
			inString = true
		case '{', '[':
			depth++
			if depth > maxDepth {
				return uiValidationError{msg: "外观配置 JSON 嵌套层级过深"}
			}
		case '}', ']':
			depth--
		}
	}
	return nil
}

func writeFileAtomicRetry(path string, data []byte) error {
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return err
	}
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, data, 0o600); err != nil {
		_ = os.Remove(tmp)
		return err
	}
	var renameErr error
	for attempt := range 5 {
		if renameErr = os.Rename(tmp, path); renameErr == nil {
			return nil
		}
		time.Sleep(time.Duration(attempt+1) * 15 * time.Millisecond)
	}
	_ = os.Remove(tmp)
	return renameErr
}

type uiAppearancePayload struct {
	Appearance json.RawMessage `json:"appearance,omitempty"`
	Schemes    json.RawMessage `json:"schemes,omitempty"`
	UpdatedAt  int64           `json:"updatedAt,omitempty"`
}

type uiAppearanceStore struct {
	mu      sync.RWMutex
	payload uiAppearancePayload
	file    string
}

func newUIAppearanceStore(file string) *uiAppearanceStore {
	store := &uiAppearanceStore{file: file}
	if file != "" {
		if raw, err := os.ReadFile(file); err == nil {
			var parsed uiAppearancePayload
			if json.Unmarshal(raw, &parsed) == nil {
				store.payload = parsed
			}
		}
	}
	return store
}

func (u *uiAppearanceStore) get() uiAppearancePayload {
	u.mu.RLock()
	defer u.mu.RUnlock()
	return u.payload
}

func (u *uiAppearanceStore) set(next uiAppearancePayload, now func() time.Time, onCommit func(uiAppearancePayload)) (uiAppearancePayload, error) {
	if len(next.Appearance) > 0 {
		trimmed := bytes.TrimSpace(next.Appearance)
		if len(trimmed) == 0 || trimmed[0] != '{' || !json.Valid(trimmed) {
			return uiAppearancePayload{}, uiValidationError{msg: "appearance 必须是合法的 JSON 对象"}
		}
		if err := checkJSONDepth(trimmed, maxUIAppearanceDepth); err != nil {
			return uiAppearancePayload{}, err
		}
		next.Appearance = trimmed
	}
	if len(next.Schemes) > 0 {
		trimmed := bytes.TrimSpace(next.Schemes)
		if len(trimmed) == 0 || trimmed[0] != '[' || !json.Valid(trimmed) {
			return uiAppearancePayload{}, uiValidationError{msg: "schemes 必须是合法的 JSON 数组"}
		}
		if err := checkJSONDepth(trimmed, maxUIAppearanceDepth); err != nil {
			return uiAppearancePayload{}, err
		}
		var list []json.RawMessage
		if err := json.Unmarshal(trimmed, &list); err != nil {
			return uiAppearancePayload{}, uiValidationError{msg: "schemes 必须是合法的 JSON 数组"}
		}
		if len(list) > maxUISchemesCount {
			return uiAppearancePayload{}, uiValidationError{msg: fmt.Sprintf("本地外观方案数量超过上限（最多 %d 套）", maxUISchemesCount)}
		}
		next.Schemes = trimmed
	}

	u.mu.Lock()
	defer u.mu.Unlock()
	// Partial updates preserve omitted sections so a client updating only appearance never wipes saved schemes.
	if len(next.Appearance) == 0 && len(u.payload.Appearance) > 0 {
		next.Appearance = u.payload.Appearance
	}
	if len(next.Schemes) == 0 && len(u.payload.Schemes) > 0 {
		next.Schemes = u.payload.Schemes
	}
	if now != nil {
		ts := now().UnixMilli()
		if ts <= u.payload.UpdatedAt {
			ts = u.payload.UpdatedAt + 1
		}
		next.UpdatedAt = ts
	}
	encoded, err := json.Marshal(next)
	if err != nil {
		return uiAppearancePayload{}, uiValidationError{msg: "序列化外观配置失败"}
	}
	if len(encoded) > maxUIAppearanceBytes {
		return uiAppearancePayload{}, uiValidationError{msg: "外观配置体积超过上限（256 KiB）"}
	}
	if u.file != "" {
		if err := writeFileAtomicRetry(u.file, encoded); err != nil {
			return uiAppearancePayload{}, fmt.Errorf("persist ui appearance: %w", err)
		}
	}
	u.payload = next
	if onCommit != nil {
		onCommit(next)
	}
	return next, nil
}

func (s *Server) handleUIAppearance(w http.ResponseWriter, r *http.Request) {
	principal, hasPrincipal := CurrentPrincipal(r.Context())
	switch r.Method {
	case http.MethodGet:
		if hasPrincipal && principal.Guest {
			writeError(w, 403, "guest_read_only", "内网访客只读查看，不能读取本机外观方案")
			return
		}
		writeJSONForRequest(w, r, 200, s.uiAppearance.get())
	case http.MethodPut:
		if hasPrincipal && principal.Guest {
			writeError(w, 403, "guest_read_only", "内网访客只读查看，不能修改本机外观设置")
			return
		}
		if hasPrincipal && !principal.Local && !principal.Scope.Allows(ScopeConfig) {
			writeError(w, 403, "insufficient_scope", "当前令牌只有只读权限，不能修改本机外观设置")
			return
		}
		body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, maxUIAppearanceBytes+1024))
		if err != nil {
			writeError(w, 400, "invalid_body", "读取外观配置请求体失败")
			return
		}
		var payload uiAppearancePayload
		if err := DecodeBody(body, &payload); err != nil {
			var fault *Fault
			if asFault(err, &fault) {
				writeError(w, fault.Status, fault.Code, fault.Message)
				return
			}
			writeError(w, 400, "invalid_request", err.Error())
			return
		}
		saved, err := s.uiAppearance.set(payload, s.options.Now, func(committed uiAppearancePayload) {
			_ = s.options.Broker.Publish("appearance", committed)
		})
		if err != nil {
			var vErr uiValidationError
			if errors.As(err, &vErr) {
				writeError(w, 400, "invalid_appearance", vErr.Error())
				return
			}
			writeError(w, 500, "storage_error", "保存本机外观配置失败，请检查数据目录权限")
			return
		}
		writeJSONForRequest(w, r, 200, saved)
	default:
		w.Header().Set("Allow", "GET, PUT")
		writeError(w, 405, "method_not_allowed", "此接口只支持 GET 或 PUT")
	}
}
