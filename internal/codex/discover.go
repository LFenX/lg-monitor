// Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor

package codex

import (
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"slices"
	"strconv"
	"strings"
)

// ResolvedInvocation is the concrete executable + prefix arguments to invoke Codex directly without shell shims.
type ResolvedInvocation struct {
	Executable string
	PrefixArgs []string
	Display    string
}

// DiscoverBinary locates the best available local Codex CLI binary.
// Preference order: explicit config -> CODEX_CLI_PATH in config.toml -> newest WindowsApps Codex Desktop ->
// npm native vendored binary -> PATH -> common user install locations.
func DiscoverBinary(explicit, codexHome string) (ResolvedInvocation, bool) {
	if explicit = strings.TrimSpace(explicit); explicit != "" {
		if inv, ok := resolveBinaryCandidate(explicit); ok {
			return inv, true
		}
	}
	home := DiscoverCodexHome(codexHome)
	var candidates []string
	if fromTOML := readTOMLString(filepath.Join(home, "config.toml"), "CODEX_CLI_PATH"); fromTOML != "" {
		candidates = append(candidates, fromTOML)
	}
	if runtime.GOOS == "windows" {
		candidates = append(candidates, windowsAppsCodexCandidates()...)
		candidates = append(candidates, windowsUserCodexCandidates(home)...)
	} else {
		candidates = append(candidates, unixCodexCandidates()...)
	}
	if found, err := exec.LookPath("codex"); err == nil && found != "" {
		candidates = append(candidates, found)
	}
	seen := map[string]bool{}
	for _, candidate := range candidates {
		clean := filepath.Clean(strings.TrimSpace(candidate))
		if clean == "" || clean == "." {
			continue
		}
		key := clean
		if runtime.GOOS == "windows" {
			key = strings.ToLower(clean)
		}
		if seen[key] {
			continue
		}
		seen[key] = true
		if inv, ok := resolveBinaryCandidate(clean); ok {
			return inv, true
		}
	}
	return ResolvedInvocation{}, false
}

// DiscoverCodexHome locates the user's .codex directory.
func DiscoverCodexHome(explicit string) string {
	if explicit = strings.TrimSpace(explicit); explicit != "" {
		return filepath.Clean(explicit)
	}
	if env := strings.TrimSpace(os.Getenv("CODEX_HOME")); env != "" {
		return filepath.Clean(env)
	}
	if home, err := os.UserHomeDir(); err == nil && home != "" {
		candidate := filepath.Join(home, ".codex")
		if info, err := os.Stat(candidate); err == nil && info.IsDir() {
			return candidate
		}
	}
	// When running as LocalSystem on Windows, scan C:\Users\<name>\.codex for a profile that has auth.json or config.toml.
	if runtime.GOOS == "windows" {
		if found := findWindowsUserCodexHome(); found != "" {
			return found
		}
	}
	if home, err := os.UserHomeDir(); err == nil && home != "" {
		return filepath.Join(home, ".codex")
	}
	return ""
}

// DiscoverWorkDir picks a safe default working directory for Codex turns.
func DiscoverWorkDir(explicit, codexHome string) string {
	if explicit = strings.TrimSpace(explicit); explicit != "" {
		if info, err := os.Stat(explicit); err == nil && info.IsDir() {
			return filepath.Clean(explicit)
		}
	}
	if codexHome != "" {
		parent := filepath.Dir(filepath.Clean(codexHome))
		if info, err := os.Stat(parent); err == nil && info.IsDir() {
			return parent
		}
	}
	if home, err := os.UserHomeDir(); err == nil && home != "" {
		return home
	}
	if cwd, err := os.Getwd(); err == nil && cwd != "" {
		return cwd
	}
	return "."
}

// DiscoverProxy returns an explicit proxy or the active environment HTTPS_PROXY / HTTP_PROXY.
func DiscoverProxy(explicit string) string {
	if explicit = strings.TrimSpace(explicit); explicit != "" {
		return explicit
	}
	for _, name := range []string{"HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy"} {
		if val := strings.TrimSpace(os.Getenv(name)); val != "" {
			return val
		}
	}
	return ""
}

// ReadConfigDefaults extracts the user's configured model and model_reasoning_effort from config.toml.
func ReadConfigDefaults(codexHome string) (model, effort string) {
	path := filepath.Join(DiscoverCodexHome(codexHome), "config.toml")
	data, err := os.ReadFile(path)
	if err != nil {
		return "", ""
	}
	for _, rawLine := range strings.Split(strings.ReplaceAll(string(data), "\r\n", "\n"), "\n") {
		line := strings.TrimSpace(rawLine)
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		if strings.HasPrefix(line, "[") {
			// Stop at the first table header; top-level keys come first in config.toml.
			break
		}
		key, value, ok := strings.Cut(line, "=")
		if !ok {
			continue
		}
		key = strings.TrimSpace(key)
		value = unquoteTOML(strings.TrimSpace(value))
		switch key {
		case "model":
			model = value
		case "model_reasoning_effort":
			effort = value
		}
	}
	return model, effort
}

func readTOMLString(path, key string) string {
	data, err := os.ReadFile(path)
	if err != nil {
		return ""
	}
	for _, rawLine := range strings.Split(strings.ReplaceAll(string(data), "\r\n", "\n"), "\n") {
		line := strings.TrimSpace(rawLine)
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		k, v, ok := strings.Cut(line, "=")
		if !ok {
			continue
		}
		if strings.TrimSpace(k) == key {
			if value := unquoteTOML(strings.TrimSpace(v)); value != "" {
				return value
			}
		}
	}
	return ""
}

func unquoteTOML(raw string) string {
	if idx := strings.Index(raw, " #"); idx > 0 {
		raw = strings.TrimSpace(raw[:idx])
	}
	if len(raw) >= 2 && raw[0] == '\'' && raw[len(raw)-1] == '\'' {
		return raw[1 : len(raw)-1]
	}
	if len(raw) >= 2 && raw[0] == '"' && raw[len(raw)-1] == '"' {
		if unquoted, err := strconv.Unquote(raw); err == nil {
			return unquoted
		}
		return raw[1 : len(raw)-1]
	}
	return raw
}

func resolveBinaryCandidate(candidate string) (ResolvedInvocation, bool) {
	info, err := os.Stat(candidate)
	if err != nil || info.IsDir() {
		return ResolvedInvocation{}, false
	}
	ext := strings.ToLower(filepath.Ext(candidate))
	// On Windows, resolve npm/pnpm .cmd/.ps1 shims directly to the native vendored codex.exe (or node + codex.js)
	// so stdin/stdout pipes and Job Object process cleanup never go through cmd.exe or powershell.exe.
	if runtime.GOOS == "windows" && (ext == ".cmd" || ext == ".ps1" || ext == ".bat" || ext == "") {
		baseDir := filepath.Dir(candidate)
		if native := findNpmVendoredCodex(baseDir); native != "" {
			return ResolvedInvocation{Executable: native, Display: native}, true
		}
		codexJS := filepath.Join(baseDir, "node_modules", "@openai", "codex", "bin", "codex.js")
		if isRegularFile(codexJS) {
			if node := findNodeNear(baseDir); node != "" {
				return ResolvedInvocation{Executable: node, PrefixArgs: []string{codexJS}, Display: candidate}, true
			}
		}
		if ext == ".cmd" || ext == ".bat" {
			return ResolvedInvocation{Executable: candidate, Display: candidate}, true
		}
		return ResolvedInvocation{}, false
	}
	if ext == ".js" || ext == ".mjs" {
		if node := findNodeNear(filepath.Dir(candidate)); node != "" {
			return ResolvedInvocation{Executable: node, PrefixArgs: []string{candidate}, Display: candidate}, true
		}
		return ResolvedInvocation{}, false
	}
	return ResolvedInvocation{Executable: candidate, Display: candidate}, true
}

func findNpmVendoredCodex(npmBinDir string) string {
	archDir := "x86_64-pc-windows-msvc"
	pkgDir := "codex-win32-x64"
	if runtime.GOARCH == "arm64" {
		archDir = "aarch64-pc-windows-msvc"
		pkgDir = "codex-win32-arm64"
	}
	candidates := []string{
		filepath.Join(npmBinDir, "node_modules", "@openai", "codex", "node_modules", "@openai", pkgDir, "vendor", archDir, "bin", "codex.exe"),
		filepath.Join(npmBinDir, "node_modules", "@openai", "codex", "node_modules", "@openai", pkgDir, "vendor", archDir, "codex", "codex.exe"),
		filepath.Join(npmBinDir, "node_modules", "@openai", pkgDir, "vendor", archDir, "bin", "codex.exe"),
		filepath.Join(npmBinDir, "node_modules", "@openai", "codex", "vendor", archDir, "bin", "codex.exe"),
	}
	for _, p := range candidates {
		if isRegularFile(p) {
			return p
		}
	}
	return ""
}

func findNodeNear(dir string) string {
	local := filepath.Join(dir, "node.exe")
	if runtime.GOOS != "windows" {
		local = filepath.Join(dir, "node")
	}
	if isRegularFile(local) {
		return local
	}
	if found, err := exec.LookPath("node"); err == nil && found != "" {
		return found
	}
	if runtime.GOOS == "windows" {
		for _, candidate := range []string{
			filepath.Join(os.Getenv("ProgramFiles"), "nodejs", "node.exe"),
			`C:\Program Files\nodejs\node.exe`,
		} {
			if isRegularFile(candidate) {
				return candidate
			}
		}
	}
	return ""
}

func windowsAppsCodexCandidates() []string {
	programFiles := os.Getenv("ProgramFiles")
	if programFiles == "" {
		programFiles = `C:\Program Files`
	}
	appsDir := filepath.Join(programFiles, "WindowsApps")
	entries, err := os.ReadDir(appsDir)
	if err != nil {
		return nil
	}
	var dirs []string
	for _, entry := range entries {
		if entry.IsDir() && strings.HasPrefix(strings.ToLower(entry.Name()), "openai.codex_") {
			dirs = append(dirs, entry.Name())
		}
	}
	// Prefer highest version folder name first.
	slices.SortFunc(dirs, func(a, b string) int { return strings.Compare(b, a) })
	var out []string
	for _, name := range dirs {
		out = append(out, filepath.Join(appsDir, name, "app", "resources", "codex.exe"))
	}
	return out
}

func windowsUserCodexCandidates(codexHome string) []string {
	var profiles []string
	if codexHome != "" {
		profiles = append(profiles, filepath.Dir(filepath.Clean(codexHome)))
	}
	if home, err := os.UserHomeDir(); err == nil && home != "" {
		profiles = append(profiles, home)
	}
	if appData := os.Getenv("APPDATA"); appData != "" {
		profiles = append(profiles, filepath.Dir(filepath.Dir(appData)))
	}
	var out []string
	for _, profile := range profiles {
		if profile == "" {
			continue
		}
		npmBin := filepath.Join(profile, "AppData", "Roaming", "npm")
		if native := findNpmVendoredCodex(npmBin); native != "" {
			out = append(out, native)
		}
		out = append(out,
			filepath.Join(npmBin, "codex.cmd"),
			filepath.Join(profile, "AppData", "Local", "pnpm", "codex.cmd"),
			filepath.Join(profile, ".volta", "bin", "codex.exe"),
			filepath.Join(profile, ".bun", "bin", "codex.exe"),
			filepath.Join(profile, "scoop", "shims", "codex.exe"),
		)
	}
	return out
}

func findWindowsUserCodexHome() string {
	systemDrive := os.Getenv("SystemDrive")
	if systemDrive == "" {
		systemDrive = "C:"
	}
	usersRoot := filepath.Join(systemDrive+`\`, "Users")
	entries, err := os.ReadDir(usersRoot)
	if err != nil {
		return ""
	}
	for _, entry := range entries {
		if !entry.IsDir() {
			continue
		}
		name := strings.ToLower(entry.Name())
		if name == "public" || name == "default" || name == "default user" || name == "all users" {
			continue
		}
		candidate := filepath.Join(usersRoot, entry.Name(), ".codex")
		if isRegularFile(filepath.Join(candidate, "auth.json")) || isRegularFile(filepath.Join(candidate, "config.toml")) {
			return candidate
		}
	}
	return ""
}

func unixCodexCandidates() []string {
	home, _ := os.UserHomeDir()
	var out []string
	if home != "" {
		out = append(out,
			filepath.Join(home, ".local", "bin", "codex"),
			filepath.Join(home, ".npm-global", "bin", "codex"),
			filepath.Join(home, ".pnpm-global", "bin", "codex"),
			filepath.Join(home, ".volta", "bin", "codex"),
			filepath.Join(home, ".bun", "bin", "codex"),
		)
	}
	out = append(out, "/usr/local/bin/codex", "/opt/homebrew/bin/codex", "/usr/bin/codex")
	return out
}

func isRegularFile(path string) bool {
	info, err := os.Stat(path)
	return err == nil && !info.IsDir()
}

var versionPattern = regexp.MustCompile(`(\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?)`)

// ParseVersion extracts a semver string from `codex --version` or app-server userAgent.
func ParseVersion(raw string) string {
	if match := versionPattern.FindStringSubmatch(raw); len(match) > 1 {
		return match[1]
	}
	return strings.TrimSpace(raw)
}

// PrettifyCommand extracts the human-readable shell payload from a PowerShell/cmd/bash wrapper command.
func PrettifyCommand(raw string) string {
	s := strings.TrimSpace(raw)
	if s == "" {
		return ""
	}
	lower := strings.ToLower(s)
	for _, marker := range []string{"-command ", "-lc ", "-c ", "/c "} {
		if idx := strings.Index(lower, marker); idx >= 0 {
			prefix := strings.ToLower(s[:idx])
			if strings.Contains(prefix, "powershell") || strings.Contains(prefix, "pwsh") ||
				strings.Contains(prefix, "cmd.exe") || strings.Contains(prefix, "/bash") ||
				strings.Contains(prefix, "/sh") || strings.Contains(prefix, "/zsh") ||
				strings.HasPrefix(prefix, "bash") || strings.HasPrefix(prefix, "sh") {
				rest := strings.TrimSpace(s[idx+len(marker):])
				if len(rest) >= 2 && ((rest[0] == '"' && rest[len(rest)-1] == '"') || (rest[0] == '\'' && rest[len(rest)-1] == '\'')) {
					rest = rest[1 : len(rest)-1]
				}
				if rest != "" {
					return rest
				}
			}
		}
	}
	return s
}
