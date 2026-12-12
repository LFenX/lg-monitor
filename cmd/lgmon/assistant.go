// Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor

package main

import (
	"bufio"
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"log/slog"
	"os"
	"path/filepath"
	"strings"

	"github.com/LFenX/lg-monitor/internal/codex"
	"github.com/LFenX/lg-monitor/internal/config"
	"github.com/spf13/cobra"
	"golang.org/x/term"
)

// newAssistantCommand connects 波西米亚 to the local Codex CLI and optionally configures Bailian vector search.
func newAssistantCommand(factory secretFactory) *cobra.Command {
	return newAssistantCommandWithRuntime(factory, codex.NewNativeRuntime())
}

func newAssistantCommandWithRuntime(factory secretFactory, runtime codex.Runtime) *cobra.Command {
	root := &cobra.Command{Use: "assistant", Short: "配置波西米亚（本机 Codex CLI 助手与选配百炼向量模型）"}

	// ---- lgmon assistant connect ----
	var connCodexPath, connCodexHome, connWorkDir, connModel, connEffort, connSandbox, connApproval, connProxy string
	var connSkipProbe, connJSON bool
	connectCmd := &cobra.Command{
		Use:   "connect",
		Short: "探测并绑定本机 Codex CLI，使波西米亚直接调用本机 Codex 与本机进程",
		Args:  noArgs,
		RunE: func(cmd *cobra.Command, _ []string) error {
			result := struct {
				OK              bool     `json:"ok"`
				Connected       bool     `json:"connected"`
				Version         string   `json:"version,omitempty"`
				CodexPath       string   `json:"codexPath,omitempty"`
				CodexHome       string   `json:"codexHome,omitempty"`
				WorkDir         string   `json:"workDir,omitempty"`
				Model           string   `json:"model,omitempty"`
				Models          []string `json:"models,omitempty"`
				ReasoningEffort string   `json:"reasoningEffort,omitempty"`
				Sandbox         string   `json:"sandbox,omitempty"`
				ApprovalPolicy  string   `json:"approvalPolicy,omitempty"`
				Proxy           string   `json:"proxy,omitempty"`
				LoggedIn        bool     `json:"loggedIn"`
				Account         string   `json:"account,omitempty"`
				Error           string   `json:"error,omitempty"`
			}{}
			work := func() error {
				home, _ := cmd.Flags().GetString("home")
				path := filepath.Join(home, "config", "settings.yaml")
				old, err := os.ReadFile(path)
				if err != nil && !errors.Is(err, fs.ErrNotExist) {
					return fmt.Errorf("读取 settings.yaml 失败：%w", err)
				}
				current, err := config.ParseSettings(old)
				if err != nil {
					return err
				}
				settings := current.Assistant
				if settings.Provider != "" || config.IsLegacyModel(settings.Model) {
					settings.Model = ""
				}
				if cmd.Flags().Changed("codex-path") {
					settings.CodexPath = strings.TrimSpace(connCodexPath)
				}
				if cmd.Flags().Changed("codex-home") {
					settings.CodexHome = strings.TrimSpace(connCodexHome)
				}
				if cmd.Flags().Changed("work-dir") {
					settings.WorkDir = strings.TrimSpace(connWorkDir)
				}
				if cmd.Flags().Changed("model") {
					settings.Model = strings.TrimSpace(connModel)
				}
				if cmd.Flags().Changed("effort") {
					settings.ReasoningEffort = strings.TrimSpace(connEffort)
				}
				if cmd.Flags().Changed("sandbox") {
					settings.Sandbox = strings.TrimSpace(connSandbox)
				}
				if cmd.Flags().Changed("approval") {
					settings.ApprovalPolicy = strings.TrimSpace(connApproval)
				}
				if cmd.Flags().Changed("proxy") {
					settings.Proxy = strings.TrimSpace(connProxy)
				} else if settings.Proxy == "" {
					settings.Proxy = codex.DiscoverProxy("")
				}
				if settings.CodexHome == "" {
					settings.CodexHome = codex.DiscoverCodexHome("")
				}
				if settings.WorkDir == "" {
					settings.WorkDir = codex.DiscoverWorkDir("", settings.CodexHome)
				}

				if !connSkipProbe {
					probe, err := runtime.Probe(cmd.Context(), codex.LaunchConfig{
						BinaryPath: settings.CodexPath,
						CodexHome:  settings.CodexHome,
						WorkDir:    settings.WorkDir,
						Proxy:      settings.Proxy,
					})
					if err != nil {
						return err
					}
					if !probe.Installed {
						return fmt.Errorf("%s", firstNonEmpty(probe.Problem, "未在本机检测到 Codex CLI"))
					}
					if !probe.LoggedIn {
						return fmt.Errorf("%s", firstNonEmpty(probe.Problem, "本机 Codex CLI 尚未登录，请先运行 codex login"))
					}
					if settings.CodexPath == "" && probe.BinaryPath != "" {
						settings.CodexPath = probe.BinaryPath
					}
					if settings.CodexHome == "" && probe.CodexHome != "" {
						settings.CodexHome = probe.CodexHome
					}
					result.Version = probe.Version
					result.LoggedIn = probe.LoggedIn
					result.Account = probe.Account
					for _, m := range probe.Models {
						result.Models = append(result.Models, m.ID)
					}
					if settings.Model == "" {
						result.Model = probe.DefaultModel
					}
				} else if settings.CodexPath == "" {
					if inv, ok := codex.DiscoverBinary("", settings.CodexHome); ok {
						settings.CodexPath = inv.Display
					}
				}

				settings.Connected = true
				updated, err := config.SetAssistant(old, settings)
				if err != nil {
					return &usageError{err}
				}
				if err := writeSettingsAtomic(path, updated); err != nil {
					return err
				}
				result.Connected = true
				result.CodexPath = settings.CodexPath
				result.CodexHome = settings.CodexHome
				result.WorkDir = settings.WorkDir
				if result.Model == "" {
					result.Model = settings.EffectiveModel()
				}
				result.ReasoningEffort = settings.EffectiveReasoningEffort()
				result.Sandbox = settings.EffectiveSandbox()
				result.ApprovalPolicy = settings.EffectiveApprovalPolicy()
				result.Proxy = settings.Proxy
				return nil
			}
			failure := work()
			result.OK = failure == nil
			if failure != nil {
				result.Error = failure.Error()
			}
			if connJSON {
				if err := json.NewEncoder(cmd.OutOrStdout()).Encode(result); err != nil {
					return fmt.Errorf("输出接入结果失败：%w", err)
				}
				if failure != nil {
					return &reportedError{failure}
				}
				return nil
			}
			if failure != nil {
				return failure
			}
			_, err := fmt.Fprintf(cmd.OutOrStdout(),
				"波西米亚已接入本机 Codex CLI（%s，版本 %s，账号 %s，模型 %s）。正在运行的 lgmon 会自动热加载生效。\n",
				result.CodexPath, firstNonEmpty(result.Version, "未知"), firstNonEmpty(result.Account, "已就绪"), firstNonEmpty(result.Model, "默认"))
			return err
		},
	}
	connectCmd.Flags().StringVar(&connCodexPath, "codex-path", "", "本机 codex 可执行文件路径；留空自动探测")
	connectCmd.Flags().StringVar(&connCodexHome, "codex-home", "", "Codex 目录（CODEX_HOME，默认 ~/.codex）")
	connectCmd.Flags().StringVar(&connWorkDir, "work-dir", "", "默认工作目录")
	connectCmd.Flags().StringVar(&connModel, "model", "", "Codex 模型 ID；留空跟随本机 Codex 默认")
	connectCmd.Flags().StringVar(&connEffort, "effort", "", "推理强度：none|minimal|low|medium|high|xhigh|max|ultra|persistent")
	connectCmd.Flags().StringVar(&connSandbox, "sandbox", "", "沙箱策略：read-only|workspace-write|danger-full-access")
	connectCmd.Flags().StringVar(&connApproval, "approval", "", "确认策略：on-request|untrusted|never")
	connectCmd.Flags().StringVar(&connProxy, "proxy", "", "可选代理地址（默认自动捕获环境变量 HTTPS_PROXY）")
	connectCmd.Flags().BoolVar(&connSkipProbe, "skip-probe", false, "跳过实时握手校验，仅写入路径与配置")
	connectCmd.Flags().BoolVar(&connJSON, "json", false, "以 JSON 输出结果")

	// ---- lgmon assistant status ----
	var statusJSON bool
	statusCmd := &cobra.Command{
		Use:   "status",
		Short: "查看波西米亚的本机 Codex CLI 接入状态与选配百炼状态",
		Args:  noArgs,
		RunE: func(cmd *cobra.Command, _ []string) error {
			home, _ := cmd.Flags().GetString("home")
			path := filepath.Join(home, "config", "settings.yaml")
			old, err := os.ReadFile(path)
			if err != nil && !errors.Is(err, fs.ErrNotExist) {
				return fmt.Errorf("读取 settings.yaml 失败：%w", err)
			}
			current, err := config.ParseSettings(old)
			if err != nil {
				return err
			}
			s := current.Assistant
			probe, _ := runtime.Probe(cmd.Context(), codex.LaunchConfig{
				BinaryPath: s.CodexPath,
				CodexHome:  s.CodexHome,
				WorkDir:    s.WorkDir,
				Proxy:      s.Proxy,
			})
			dashKey := false
			if store, err := factory(home, slog.Default()); err == nil {
				for _, ref := range []string{config.DashScopeKeyRef, config.QwenKeyRef} {
					v, err := store.Get(cmd.Context(), ref)
					ok := err == nil && len(bytes.TrimSpace(v)) > 0
					clear(v)
					if ok {
						dashKey = true
						break
					}
				}
			}
			connected := s.Connected || s.CodexPath != "" || s.CodexHome != ""
			out := struct {
				Configured   bool              `json:"configured"`
				Connected    bool              `json:"connected"`
				Codex        codex.ProbeResult `json:"codex"`
				Model        string            `json:"model,omitempty"`
				Sandbox      string            `json:"sandbox"`
				Approval     string            `json:"approvalPolicy"`
				DashScopeKey bool              `json:"dashscopeKey"`
				Region       string            `json:"region"`
			}{
				Configured:   connected && probe.Installed && probe.LoggedIn,
				Connected:    connected,
				Codex:        probe,
				Model:        firstNonEmpty(s.EffectiveModel(), probe.DefaultModel),
				Sandbox:      s.EffectiveSandbox(),
				Approval:     s.EffectiveApprovalPolicy(),
				DashScopeKey: dashKey,
				Region:       s.EffectiveRegion(),
			}
			if statusJSON {
				return json.NewEncoder(cmd.OutOrStdout()).Encode(out)
			}
			state := "未接入"
			if out.Configured {
				state = "已就绪"
			}
			_, err = fmt.Fprintf(cmd.OutOrStdout(),
				"波西米亚状态：%s\nCodex CLI：%s（版本 %s，登录：%v，模型：%s）\n权限策略：sandbox=%s, approval=%s\n选配百炼向量模型：已配置=%v（地域 %s）\n",
				state, firstNonEmpty(probe.BinaryPath, "未检测到"), firstNonEmpty(probe.Version, "-"), probe.LoggedIn,
				firstNonEmpty(out.Model, "默认"), out.Sandbox, out.Approval, out.DashScopeKey, out.Region)
			return err
		},
	}
	statusCmd.Flags().BoolVar(&statusJSON, "json", false, "以 JSON 输出结果")

	// ---- lgmon assistant set ----
	var codexPath, codexHome, workDir, model, effort, sandbox, approval, proxy, region, embedding, rerank, keys string
	var disconnect, setJSON bool
	set := &cobra.Command{
		Use:   "set",
		Short: "修改波西米亚的 Codex 参数或选配百炼向量模型；选配密钥从标准输入读取，不回显",
		Args:  noArgs,
		RunE: func(cmd *cobra.Command, _ []string) error {
			result := struct {
				OK              bool   `json:"ok"`
				Connected       bool   `json:"connected"`
				CodexPath       string `json:"codexPath,omitempty"`
				CodexHome       string `json:"codexHome,omitempty"`
				Model           string `json:"model,omitempty"`
				ReasoningEffort string `json:"reasoningEffort,omitempty"`
				Sandbox         string `json:"sandbox,omitempty"`
				ApprovalPolicy  string `json:"approvalPolicy,omitempty"`
				Region          string `json:"region,omitempty"`
				EmbeddingModel  string `json:"embeddingModel,omitempty"`
				RerankModel     string `json:"rerankModel,omitempty"`
				DashScopeKey    bool   `json:"dashscopeKey"`
				Error           string `json:"error,omitempty"`
			}{}
			work := func() error {
				readDashScope := false
				switch keys {
				case "none", "":
				case "dashscope":
					readDashScope = true
				default:
					return &usageError{fmt.Errorf("--key 必须是 dashscope 或 none（波西米亚已改用本机 Codex CLI，不再需要 DeepSeek 密钥）")}
				}
				home, _ := cmd.Flags().GetString("home")
				path := filepath.Join(home, "config", "settings.yaml")
				old, err := os.ReadFile(path)
				if err != nil && !errors.Is(err, fs.ErrNotExist) {
					return fmt.Errorf("读取 settings.yaml 失败：%w", err)
				}
				current, err := config.ParseSettings(old)
				if err != nil {
					return err
				}
				settings := current.Assistant
				if disconnect {
					settings.Connected = false
					settings.CodexPath = ""
					settings.CodexHome = ""
				}
				for flag, field := range map[string]*string{
					"codex-path": &settings.CodexPath, "codex-home": &settings.CodexHome, "work-dir": &settings.WorkDir,
					"model": &settings.Model, "effort": &settings.ReasoningEffort, "sandbox": &settings.Sandbox,
					"approval": &settings.ApprovalPolicy, "proxy": &settings.Proxy,
					"region": &settings.Region, "embedding-model": &settings.EmbeddingModel, "rerank-model": &settings.RerankModel,
				} {
					if cmd.Flags().Changed(flag) {
						value, _ := cmd.Flags().GetString(flag)
						*field = strings.TrimSpace(value)
					}
				}
				if cmd.Flags().Changed("codex-path") && settings.CodexPath != "" && !disconnect {
					settings.Connected = true
				}
				updated, err := config.SetAssistant(old, settings)
				if err != nil {
					return &usageError{err}
				}
				terminal := false
				if file, ok := cmd.InOrStdin().(*os.File); ok && file == os.Stdin && !setJSON {
					terminal = true
				}
				store, storeErr := factory(home, slog.Default())
				if readDashScope {
					if storeErr != nil {
						return storeErr
					}
					if terminal {
						if _, err := fmt.Fprint(cmd.ErrOrStderr(), "粘贴选配百炼 API Key 后按回车（输入不会显示）："); err != nil {
							return err
						}
					}
					lines := bufio.NewReader(cmd.InOrStdin())
					value, err := readKeyLine(cmd.InOrStdin(), lines)
					if err != nil {
						return err
					}
					if len(value) == 0 {
						return fmt.Errorf("密钥内容不能为空")
					}
					err = store.Set(cmd.Context(), config.DashScopeKeyRef, value)
					clear(value)
					if err != nil {
						return err
					}
				}
				if storeErr == nil {
					v, err := store.Get(cmd.Context(), config.DashScopeKeyRef)
					result.DashScopeKey = err == nil && len(bytes.TrimSpace(v)) > 0
					clear(v)
				}
				if err := writeSettingsAtomic(path, updated); err != nil {
					return err
				}
				result.Connected = settings.Connected
				result.CodexPath = settings.CodexPath
				result.CodexHome = settings.CodexHome
				result.Model = settings.EffectiveModel()
				result.ReasoningEffort = settings.EffectiveReasoningEffort()
				result.Sandbox = settings.EffectiveSandbox()
				result.ApprovalPolicy = settings.EffectiveApprovalPolicy()
				result.Region = settings.EffectiveRegion()
				result.EmbeddingModel = settings.EffectiveEmbeddingModel()
				result.RerankModel = settings.EffectiveRerankModel()
				return nil
			}
			failure := work()
			result.OK = failure == nil
			if failure != nil {
				result.Error = failure.Error()
			}
			if setJSON {
				if err := json.NewEncoder(cmd.OutOrStdout()).Encode(result); err != nil {
					return fmt.Errorf("输出助手设置结果失败：%w", err)
				}
				if failure != nil {
					return &reportedError{failure}
				}
				return nil
			}
			if failure != nil {
				return failure
			}
			_, err := fmt.Fprintf(cmd.OutOrStdout(),
				"\n波西米亚已更新：Codex 模型 %s（sandbox=%s, approval=%s），选配百炼 %s（已保存密钥=%v）。正在运行的监控器会自动热加载。\n",
				firstNonEmpty(result.Model, "跟随 Codex 默认"), result.Sandbox, result.ApprovalPolicy, result.Region, result.DashScopeKey)
			return err
		},
	}
	set.Flags().StringVar(&codexPath, "codex-path", "", "本机 codex 可执行文件路径")
	set.Flags().StringVar(&codexHome, "codex-home", "", "Codex 目录（CODEX_HOME）")
	set.Flags().StringVar(&workDir, "work-dir", "", "默认工作目录")
	set.Flags().StringVar(&model, "model", "", "Codex 对话模型，留空跟随本机 Codex 默认")
	set.Flags().StringVar(&effort, "effort", "", "推理强度：none|minimal|low|medium|high|xhigh|max|ultra|persistent")
	set.Flags().StringVar(&sandbox, "sandbox", "", "沙箱策略：read-only|workspace-write|danger-full-access")
	set.Flags().StringVar(&approval, "approval", "", "确认策略：on-request|untrusted|never")
	set.Flags().StringVar(&proxy, "proxy", "", "可选代理地址")
	set.Flags().StringVar(&region, "region", "", "选配百炼地域：beijing（默认）或 singapore")
	set.Flags().StringVar(&embedding, "embedding-model", "", "选配百炼向量模型，省略为 "+config.DefaultEmbeddingModel)
	set.Flags().StringVar(&rerank, "rerank-model", "", "选配百炼 rerank 模型，省略为 "+config.DefaultRerankModel)
	set.Flags().StringVar(&keys, "key", "none", "是否从标准输入读取选配百炼密钥：dashscope 或 none（默认）")
	set.Flags().BoolVar(&disconnect, "disconnect", false, "断开当前本机 Codex CLI 绑定")
	set.Flags().BoolVar(&setJSON, "json", false, "以 JSON 输出结果")

	root.AddCommand(connectCmd, statusCmd, set)
	return root
}

func writeSettingsAtomic(path string, updated []byte) error {
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return fmt.Errorf("创建配置目录失败：%w", err)
	}
	temporary := path + ".lgmon-tmp"
	if err := os.WriteFile(temporary, updated, 0o600); err != nil {
		return fmt.Errorf("写入 settings.yaml 失败：%w", err)
	}
	if err := os.Rename(temporary, path); err != nil {
		os.Remove(temporary)
		return fmt.Errorf("替换 settings.yaml 失败：%w", err)
	}
	return nil
}

func firstNonEmpty(values ...string) string {
	for _, v := range values {
		if strings.TrimSpace(v) != "" {
			return v
		}
	}
	return ""
}

// readKeyLine reads one key: hidden from a terminal, otherwise one line.
func readKeyLine(input io.Reader, lines *bufio.Reader) ([]byte, error) {
	if file, ok := input.(*os.File); ok && term.IsTerminal(int(file.Fd())) {
		value, err := term.ReadPassword(int(file.Fd()))
		if err != nil {
			return nil, &secretInputError{cause: err}
		}
		return bytes.TrimSpace(value), nil
	}
	value, err := lines.ReadBytes(byte(10))
	if err != nil && !errors.Is(err, io.EOF) {
		return nil, &secretInputError{cause: err}
	}
	if len(value) > 65536 {
		clear(value)
		return nil, fmt.Errorf("密钥不能超过 64KiB")
	}
	return bytes.TrimSpace(value), nil
}
