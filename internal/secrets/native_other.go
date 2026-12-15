//go:build !windows

// Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor

package secrets

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"strconv"
	"sync"
)

// Without DPAPI the vault is sealed with a random key kept next to it, readable only by its owner. File
// permissions do the protecting, as they do for an SSH key; the key file keeps secrets.json from ever
// holding plain text, so a copied or backed-up vault alone reveals nothing.
type keyFileProtector struct {
	path string
	mu   sync.Mutex
	key  []byte
}

type filePolicy struct{}

func nativeAdapters(home string) (Protector, AccessPolicy, error) {
	if home == "" {
		return nil, nil, fmt.Errorf("密钥库需要数据目录")
	}
	return &keyFileProtector{path: filepath.Join(home, "data", "secrets.key")}, filePolicy{}, nil
}

func (p *keyFileProtector) cipher() (cipher.AEAD, error) {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.key == nil {
		key, err := os.ReadFile(p.path)
		if errors.Is(err, fs.ErrNotExist) {
			key = make([]byte, 32)
			if _, err := rand.Read(key); err != nil {
				return nil, fmt.Errorf("生成密钥库主密钥失败：%w", err)
			}
			if err := os.MkdirAll(filepath.Dir(p.path), 0o700); err != nil {
				return nil, fmt.Errorf("创建密钥目录失败：%w", err)
			}
			// Write and fsync a temp file first, then atomically hard-link onto p.path so concurrent starters
			// hitting fs.ErrExist never observe a newly created 0-byte key file.
			tmpFile, tmpErr := os.CreateTemp(filepath.Dir(p.path), ".secrets-key-*.tmp")
			if tmpErr != nil {
				return nil, fmt.Errorf("保存密钥库主密钥失败：%w", tmpErr)
			}
			tmpPath := tmpFile.Name()
			if chmodErr := tmpFile.Chmod(0o600); chmodErr != nil {
				_ = tmpFile.Close()
				_ = os.Remove(tmpPath)
				return nil, fmt.Errorf("设置密钥库主密钥权限失败：%w", chmodErr)
			}
			_, writeErr := tmpFile.Write(key)
			if syncErr := tmpFile.Sync(); writeErr == nil {
				writeErr = syncErr
			}
			if closeErr := tmpFile.Close(); writeErr == nil {
				writeErr = closeErr
			}
			if writeErr != nil {
				_ = os.Remove(tmpPath)
				return nil, fmt.Errorf("保存密钥库主密钥失败：%w", writeErr)
			}
			linkErr := os.Link(tmpPath, p.path)
			if errors.Is(linkErr, fs.ErrExist) {
				_ = os.Remove(tmpPath)
				key, err = os.ReadFile(p.path)
			} else if linkErr != nil {
				// Android SELinux / FUSE filesystems can block link(2); fall back to rename when target is absent.
				if _, statErr := os.Lstat(p.path); errors.Is(statErr, fs.ErrNotExist) {
					if renErr := os.Rename(tmpPath, p.path); renErr == nil {
						err = nil
					} else {
						_ = os.Remove(tmpPath)
						return nil, fmt.Errorf("保存密钥库主密钥失败：%w", renErr)
					}
				} else {
					_ = os.Remove(tmpPath)
					key, err = os.ReadFile(p.path)
				}
			} else {
				_ = os.Remove(tmpPath)
				err = nil
			}
		}
		if err != nil {
			return nil, fmt.Errorf("读取密钥库主密钥失败：%w", err)
		}
		if len(key) != 32 {
			return nil, fmt.Errorf("密钥库主密钥 %s 已损坏，请恢复备份", p.path)
		}
		p.key = key
	}
	block, err := aes.NewCipher(p.key)
	if err != nil {
		return nil, err
	}
	return cipher.NewGCM(block)
}

func (p *keyFileProtector) Encrypt(value []byte) ([]byte, error) {
	aead, err := p.cipher()
	if err != nil {
		return nil, err
	}
	nonce := make([]byte, aead.NonceSize())
	if _, err := rand.Read(nonce); err != nil {
		return nil, err
	}
	return aead.Seal(nonce, nonce, value, nil), nil
}

func (p *keyFileProtector) Decrypt(value []byte) ([]byte, error) {
	aead, err := p.cipher()
	if err != nil {
		return nil, err
	}
	if len(value) < aead.NonceSize() {
		return nil, fmt.Errorf("密文太短")
	}
	return aead.Open(nil, value[:aead.NonceSize()], value[aead.NonceSize():], nil)
}

func (filePolicy) CurrentUser() (string, error) { return "uid:" + strconv.Itoa(os.Geteuid()), nil }

func (filePolicy) Secure(path, _ string) error { return os.Chmod(path, 0o600) }

func replaceFile(temporary, destination string) error { return os.Rename(temporary, destination) }
