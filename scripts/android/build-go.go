//go:build ignore

// Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor

// android-go-build compiles ./cmd/lgmon for an Android Linux ABI (arm64 or amd64) using a
// temporary -modfile copy of modernc.org/libc with our Android seccomp syscall translation layer.
// The repository's go.mod and go.sum remain completely untouched.
package main

import (
	"flag"
	"fmt"
	"io"
	"io/fs"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
)

func main() {
	arch := flag.String("arch", "arm64", "target GOARCH (arm64 or amd64)")
	out := flag.String("o", "", "output binary path")
	ldflags := flag.String("ldflags", "", "linker flags")
	flag.Parse()

	if *out == "" || (*arch != "arm64" && *arch != "amd64") {
		fmt.Fprintf(os.Stderr, "usage: go run scripts/android/build-go.go -arch arm64|amd64 -o <path> [-ldflags ...]\n")
		os.Exit(2)
	}

	// Locate modernc.org/libc inside GOMODCACHE. Keep stderr separate so "go: downloading ..." lines
	// on cold CI caches never pollute the directory path returned on stdout.
	listCmd := exec.Command("go", "list", "-f", "{{.Dir}}", "modernc.org/libc")
	listCmd.Env = append(os.Environ(), "CGO_ENABLED=0", "GOOS=linux", "GOARCH="+*arch)
	listCmd.Stderr = os.Stderr
	libcOut, err := listCmd.Output()
	if err != nil {
		fmt.Fprintf(os.Stderr, "locate modernc.org/libc: %v\n", err)
		os.Exit(1)
	}
	libcSrc := strings.TrimSpace(string(libcOut))

	tmpDir, err := os.MkdirTemp("", "lgmon-android-gobuild-*")
	if err != nil {
		fmt.Fprintf(os.Stderr, "create temp dir: %v\n", err)
		os.Exit(1)
	}
	defer os.RemoveAll(tmpDir)

	libcDst := filepath.Join(tmpDir, "libc")
	if err := copyDir(libcSrc, libcDst); err != nil {
		fmt.Fprintf(os.Stderr, "stage modernc.org/libc: %v\n", err)
		os.Exit(1)
	}
	tmpl, err := os.ReadFile(filepath.Join("scripts", "android", "syscall_musl_android.go.tmpl"))
	if err != nil {
		fmt.Fprintf(os.Stderr, "read syscall_musl_android.go.tmpl: %v\n", err)
		os.Exit(1)
	}
	if err := os.WriteFile(filepath.Join(libcDst, "syscall_musl.go"), tmpl, 0o600); err != nil {
		fmt.Fprintf(os.Stderr, "write patched syscall_musl.go: %v\n", err)
		os.Exit(1)
	}

	goModRaw, err := os.ReadFile("go.mod")
	if err != nil {
		fmt.Fprintf(os.Stderr, "read go.mod: %v\n", err)
		os.Exit(1)
	}
	goSumRaw, err := os.ReadFile("go.sum")
	if err != nil {
		fmt.Fprintf(os.Stderr, "read go.sum: %v\n", err)
		os.Exit(1)
	}

	modFile := filepath.Join(tmpDir, "go.android.mod")
	sumFile := filepath.Join(tmpDir, "go.android.sum")
	patchedMod := string(goModRaw) + "\nreplace modernc.org/libc => " + filepath.ToSlash(libcDst) + "\n"
	if err := os.WriteFile(modFile, []byte(patchedMod), 0o600); err != nil {
		fmt.Fprintf(os.Stderr, "write temp go.mod: %v\n", err)
		os.Exit(1)
	}
	if err := os.WriteFile(sumFile, goSumRaw, 0o600); err != nil {
		fmt.Fprintf(os.Stderr, "write temp go.sum: %v\n", err)
		os.Exit(1)
	}

	args := []string{"build", "-modfile", modFile, "-tags", "webui", "-trimpath"}
	if *ldflags != "" {
		args = append(args, "-ldflags", *ldflags)
	}
	args = append(args, "-o", *out, "./cmd/lgmon")

	buildCmd := exec.Command("go", args...)
	buildCmd.Env = append(os.Environ(), "CGO_ENABLED=0", "GOOS=linux", "GOARCH="+*arch)
	buildCmd.Stdout = os.Stdout
	buildCmd.Stderr = os.Stderr
	if err := buildCmd.Run(); err != nil {
		fmt.Fprintf(os.Stderr, "android go build (%s) failed: %v\n", *arch, err)
		os.Exit(1)
	}
}

func copyDir(src, dst string) error {
	return filepath.WalkDir(src, func(path string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		rel, err := filepath.Rel(src, path)
		if err != nil {
			return err
		}
		target := filepath.Join(dst, rel)
		if d.IsDir() {
			return os.MkdirAll(target, 0o700)
		}
		// Skip tests and unrelated OS/arch ccgo files to keep staging instant.
		name := d.Name()
		if strings.HasSuffix(name, "_test.go") {
			return nil
		}
		in, err := os.Open(path)
		if err != nil {
			return err
		}
		defer in.Close()
		out, err := os.OpenFile(target, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o600)
		if err != nil {
			return err
		}
		defer out.Close()
		_, err = io.Copy(out, in)
		return err
	})
}
