// Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor

package collector

import (
	"context"
	"errors"
	"fmt"
	"time"
)

type workingDirectoryReader interface {
	ReadDirectory(context.Context, ProcessIdentity) (string, error)
}

type nativeWorkingDirectoryReader struct{}

type workingDirectorySample struct {
	at    time.Time
	value string
	err   error
}

func (s *processSource) WorkingDirectory(ctx context.Context, identity ProcessIdentity) (string, error) {
	if err := ctx.Err(); err != nil {
		return "", fmt.Errorf("工作目录读取已取消：%w", err)
	}
	s.mu.Lock()
	if _, exists := s.details[identity]; !exists {
		s.mu.Unlock()
		return "", fmt.Errorf("进程身份已退出或改变，请等待下一次进程采集")
	}
	at := s.now()
	if cached, exists := s.workingDirs[identity]; exists && at.Sub(cached.at) >= 0 && at.Sub(cached.at) < 10*time.Second {
		s.mu.Unlock()
		return cached.value, cached.err
	}
	reader := s.directories
	s.mu.Unlock()

	// Release s.mu during PEB / procfs read so slow working-directory lookups never stall 2s snapshots.
	value, err := reader.ReadDirectory(ctx, identity)
	if err == nil && value == "" {
		// Access-denied PEB reads can return an empty string without an error.
		err = fmt.Errorf("工作目录读取为空，无法确认目录匹配")
	}
	if err != nil {
		err = fmt.Errorf("读取 PID %d 的工作目录失败：%w", identity.PID, err)
		value = ""
	}
	if !errors.Is(err, context.Canceled) && !errors.Is(err, context.DeadlineExceeded) {
		s.mu.Lock()
		if _, alive := s.details[identity]; alive {
			s.workingDirs[identity] = workingDirectorySample{at: at, value: value, err: err}
		}
		s.mu.Unlock()
	}
	return value, err
}
