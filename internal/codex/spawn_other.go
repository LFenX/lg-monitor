// Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor

//go:build !windows

package codex

import (
	"context"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"syscall"
)

type processHandle struct {
	cmd      *exec.Cmd
	stdin    io.WriteCloser
	stdout   io.ReadCloser
	stderr   io.ReadCloser
	once     sync.Once
	waitOnce sync.Once
	waitErr  error
}

func (p *processHandle) Stdin() io.WriteCloser { return p.stdin }
func (p *processHandle) Stdout() io.ReadCloser { return p.stdout }
func (p *processHandle) Stderr() io.ReadCloser { return p.stderr }

func (p *processHandle) Wait() error {
	if p.cmd == nil {
		return nil
	}
	p.waitOnce.Do(func() {
		p.waitErr = p.cmd.Wait()
	})
	return p.waitErr
}

func (p *processHandle) Close() {
	p.once.Do(func() {
		if p.stdin != nil {
			_ = p.stdin.Close()
		}
		if p.cmd != nil && p.cmd.Process != nil {
			_ = syscall.Kill(-p.cmd.Process.Pid, syscall.SIGKILL)
			_ = p.cmd.Process.Kill()
		}
		if p.stdout != nil {
			_ = p.stdout.Close()
		}
		if p.stderr != nil {
			_ = p.stderr.Close()
		}
		// Reap the killed subprocess so Unix systems never accumulate <defunct> zombies.
		_ = p.Wait()
	})
}

func spawnCodexProcess(ctx context.Context, inv ResolvedInvocation, args []string, cfg LaunchConfig) (*processHandle, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	allArgs := append(append([]string{}, inv.PrefixArgs...), args...)
	cmd := exec.Command(inv.Executable, allArgs...)
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	workDir := DiscoverWorkDir(cfg.WorkDir, cfg.CodexHome)
	if _, err := os.Stat(workDir); err == nil {
		cmd.Dir = workDir
	}
	env := os.Environ()
	if home := strings.TrimSpace(cfg.CodexHome); home != "" {
		env = append(env, "CODEX_HOME="+home)
	}
	if proxy := strings.TrimSpace(cfg.Proxy); proxy != "" {
		env = append(env, "HTTPS_PROXY="+proxy, "HTTP_PROXY="+proxy)
	}
	if exeDir := filepath.Dir(inv.Executable); exeDir != "" {
		env = append(env, "PATH="+exeDir+string(os.PathListSeparator)+os.Getenv("PATH"))
	}
	env = append(env, "NO_COLOR=1")
	cmd.Env = env

	stdin, err := cmd.StdinPipe()
	if err != nil {
		return nil, err
	}
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		stdin.Close()
		return nil, err
	}
	stderr, err := cmd.StderrPipe()
	if err != nil {
		stdin.Close()
		stdout.Close()
		return nil, err
	}
	if err := cmd.Start(); err != nil {
		stdin.Close()
		stdout.Close()
		stderr.Close()
		return nil, fmt.Errorf("启动本机 Codex 失败：%w", err)
	}
	return &processHandle{cmd: cmd, stdin: stdin, stdout: stdout, stderr: stderr}, nil
}
