// Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor

package config

import (
	"bytes"
	"fmt"
	"net/url"
	"strings"
	"unicode"

	"gopkg.in/yaml.v3"
)

// AssistantSettings configures 波西米亚, the in-page assistant powered by the local Codex CLI.
// 百炼 (DashScope) is optional and adds semantic vector + rerank search over lgmon's guides and service docs.
type AssistantSettings struct {
	Connected       bool   `yaml:"connected,omitempty" json:"connected,omitempty" jsonschema_description:"是否已完成本机 Codex CLI 接入。"`
	CodexPath       string `yaml:"codexPath,omitempty" json:"codexPath,omitempty" jsonschema:"maxLength=1024" jsonschema_description:"本机 codex 可执行文件路径；留空时自动探测。"`
	CodexHome       string `yaml:"codexHome,omitempty" json:"codexHome,omitempty" jsonschema:"maxLength=1024" jsonschema_description:"Codex 配置与登录目录（CODEX_HOME，通常为 ~/.codex）；留空时自动探测。"`
	WorkDir         string `yaml:"workDir,omitempty" json:"workDir,omitempty" jsonschema:"maxLength=1024" jsonschema_description:"Codex 执行命令时的默认工作目录；留空时使用用户主目录或 lgmon 目录。"`
	Model           string `yaml:"model,omitempty" json:"model,omitempty" jsonschema:"maxLength=200" jsonschema_description:"Codex 对话模型；省略时沿用本机 Codex 的默认模型。"`
	ReasoningEffort string `yaml:"reasoningEffort,omitempty" json:"reasoningEffort,omitempty" jsonschema:"enum=,enum=none,enum=minimal,enum=low,enum=medium,enum=high,enum=xhigh,enum=max,enum=ultra,enum=persistent" jsonschema_description:"Codex 推理强度：留空沿用默认，可选 none、minimal、low、medium、high、xhigh、max、ultra、persistent。"`
	Sandbox         string `yaml:"sandbox,omitempty" json:"sandbox,omitempty" jsonschema:"enum=,enum=read-only,enum=workspace-write,enum=danger-full-access" jsonschema_description:"Codex 本机沙箱策略：read-only、workspace-write（默认）或 danger-full-access。"`
	ApprovalPolicy  string `yaml:"approvalPolicy,omitempty" json:"approvalPolicy,omitempty" jsonschema:"enum=,enum=on-request,enum=untrusted,enum=never" jsonschema_description:"Codex 执行敏感本机命令时的确认策略：on-request（默认，在对话中弹窗确认）、untrusted 或 never。"`
	QuestionNotify  *bool  `yaml:"questionNotify,omitempty" json:"questionNotify,omitempty" jsonschema_description:"波西米亚在对话中主动向你提问时，弹出系统桌面通知提醒；省略时默认开启。"`
	Proxy           string `yaml:"proxy,omitempty" json:"proxy,omitempty" jsonschema:"maxLength=500" jsonschema_description:"可选代理地址（http:// 或 https://），供系统服务模式下启动本机 Codex 时继承代理。"`

	// Optional Alibaba Bailian (DashScope) semantic retrieval settings.
	Region         string `yaml:"region,omitempty" json:"region,omitempty" jsonschema:"enum=beijing,enum=singapore" jsonschema_description:"百炼地域（选配）：beijing（默认，国内）或 singapore（国际）。"`
	EmbeddingModel string `yaml:"embeddingModel,omitempty" json:"embeddingModel,omitempty" jsonschema:"maxLength=200" jsonschema_description:"百炼向量模型（选配），省略时用 qwen3.7-text-embedding。"`
	RerankModel    string `yaml:"rerankModel,omitempty" json:"rerankModel,omitempty" jsonschema:"maxLength=200" jsonschema_description:"百炼 rerank 模型（选配），省略时用 qwen3.7-text-rerank。"`

	// Legacy fields from older cloud-API versions. Kept only so older settings.yaml files parse cleanly; dropped on save.
	Provider string `yaml:"provider,omitempty" json:"provider,omitempty" jsonschema_description:"旧版字段，已停用。"`
	BaseURL  string `yaml:"baseUrl,omitempty" json:"baseUrl,omitempty" jsonschema_description:"旧版字段，已停用。"`
	KeyRef   string `yaml:"keyRef,omitempty" json:"keyRef,omitempty" jsonschema_description:"旧版字段，已停用。"`
}

const (
	DefaultCodexSandbox   = "workspace-write"
	DefaultCodexApproval  = "on-request"
	DefaultEmbeddingModel = "qwen3.7-text-embedding"
	DefaultRerankModel    = "qwen3.7-text-rerank"
	DashScopeKeyRef       = "assistant-dashscope-key"
	// QwenKeyRef held a 百炼 key in older setups; it serves optional embeddings and rerank just as well.
	QwenKeyRef = "assistant-qwen-key"
)

// IsLegacyModel reports whether a saved model ID belongs to the retired cloud-API setup (DeepSeek/Claude/etc.).
func IsLegacyModel(model string) bool {
	lower := strings.ToLower(strings.TrimSpace(model))
	return strings.HasPrefix(lower, "deepseek") || strings.HasPrefix(lower, "claude-")
}

// EffectiveModel returns the configured Codex model override, or "" to follow Codex's own default model.
func (s AssistantSettings) EffectiveModel() string {
	model := strings.TrimSpace(s.Model)
	if model == "" || IsLegacyModel(model) {
		return ""
	}
	return model
}

func (s AssistantSettings) EffectiveReasoningEffort() string {
	return strings.TrimSpace(s.ReasoningEffort)
}

func (s AssistantSettings) EffectiveSandbox() string {
	switch strings.TrimSpace(s.Sandbox) {
	case "read-only", "workspace-write", "danger-full-access":
		return strings.TrimSpace(s.Sandbox)
	default:
		return DefaultCodexSandbox
	}
}

func (s AssistantSettings) EffectiveApprovalPolicy() string {
	switch strings.TrimSpace(s.ApprovalPolicy) {
	case "on-request", "untrusted", "never":
		return strings.TrimSpace(s.ApprovalPolicy)
	default:
		return DefaultCodexApproval
	}
}

// ShouldNotifyQuestion reports whether Bohemia should pop a system notification when asking a question.
func (s AssistantSettings) ShouldNotifyQuestion() bool {
	return s.QuestionNotify == nil || *s.QuestionNotify
}

func (s AssistantSettings) EffectiveRegion() string {
	if s.Region == "singapore" {
		return "singapore"
	}
	return "beijing"
}

// DashScopeURL is the optional 百炼 endpoint for the chosen region.
func (s AssistantSettings) DashScopeURL() string {
	if s.EffectiveRegion() == "singapore" {
		return "https://dashscope-intl.aliyuncs.com"
	}
	return "https://dashscope.aliyuncs.com"
}

func (s AssistantSettings) EffectiveEmbeddingModel() string {
	if model := strings.TrimSpace(s.EmbeddingModel); model != "" {
		return model
	}
	return DefaultEmbeddingModel
}

func (s AssistantSettings) EffectiveRerankModel() string {
	if model := strings.TrimSpace(s.RerankModel); model != "" {
		return model
	}
	return DefaultRerankModel
}

// Check reports why these settings cannot be used, without contacting anyone.
func (s AssistantSettings) Check() error {
	if s.Region != "" && s.Region != "beijing" && s.Region != "singapore" {
		return fmt.Errorf("assistant.region 必须是 beijing 或 singapore")
	}
	switch s.Sandbox {
	case "", "read-only", "workspace-write", "danger-full-access":
	default:
		return fmt.Errorf("assistant.sandbox 必须是 read-only、workspace-write 或 danger-full-access")
	}
	switch s.ApprovalPolicy {
	case "", "on-request", "untrusted", "never":
	default:
		return fmt.Errorf("assistant.approvalPolicy 必须是 on-request、untrusted 或 never")
	}
	switch s.ReasoningEffort {
	case "", "none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra", "persistent":
	default:
		return fmt.Errorf("assistant.reasoningEffort 必须是 none、minimal、low、medium、high、xhigh、max、ultra、persistent 或留空")
	}
	for name, value := range map[string]string{"model": s.Model, "embeddingModel": s.EmbeddingModel, "rerankModel": s.RerankModel} {
		if len(value) > 200 || strings.ContainsAny(value, " \t\r\n") {
			return fmt.Errorf("assistant.%s 必须是不含空格、最多 200 个字符的模型 ID", name)
		}
	}
	for name, value := range map[string]string{"codexPath": s.CodexPath, "codexHome": s.CodexHome, "workDir": s.WorkDir} {
		if len(value) > 1024 || strings.ContainsFunc(value, unicode.IsControl) {
			return fmt.Errorf("assistant.%s 长度不能超过 1024 且不能包含控制字符", name)
		}
	}
	if proxy := strings.TrimSpace(s.Proxy); proxy != "" {
		if len(proxy) > 500 || strings.ContainsFunc(proxy, unicode.IsControl) {
			return fmt.Errorf("assistant.proxy 格式无效")
		}
		parsed, err := url.Parse(proxy)
		if err != nil || (parsed.Scheme != "http" && parsed.Scheme != "https" && parsed.Scheme != "socks5") || parsed.Host == "" {
			return fmt.Errorf("assistant.proxy 必须是完整的 http://、https:// 或 socks5:// 代理地址")
		}
	}
	return nil
}

// SetAssistant replaces the assistant block of a settings document and keeps everything else as written.
// Legacy cloud-provider fields and retired DeepSeek models are stripped on save.
func SetAssistant(data []byte, value AssistantSettings) ([]byte, error) {
	if IsLegacyModel(value.Model) {
		value.Model = ""
	}
	value.Provider, value.BaseURL, value.KeyRef = "", "", ""
	if err := value.Check(); err != nil {
		return nil, err
	}
	return setSettingsSection(data, "assistant", value)
}

// SetProgramNames replaces the programNames section of settings.yaml and keeps everything else as written.
func SetProgramNames(data []byte, value []ProgramName) ([]byte, error) {
	return setSettingsSection(data, "programNames", value)
}

// SetLAN replaces the lan section of settings.yaml and keeps everything else as written.
func SetLAN(data []byte, value LANSettings) ([]byte, error) {
	return setSettingsSection(data, "lan", value)
}

func setSettingsSection(data []byte, key string, value any) ([]byte, error) {
	var doc yaml.Node
	if len(bytes.TrimSpace(data)) > 0 {
		if err := yaml.Unmarshal(data, &doc); err != nil {
			return nil, fmt.Errorf("解析 settings.yaml 失败：%w", err)
		}
	}
	if len(doc.Content) == 0 {
		doc = yaml.Node{Kind: yaml.DocumentNode, Content: []*yaml.Node{{Kind: yaml.MappingNode, Tag: "!!map"}}}
	}
	root := doc.Content[0]
	if root.Kind != yaml.MappingNode {
		return nil, fmt.Errorf("settings.yaml 的根节点必须是对象")
	}
	var encoded yaml.Node
	if err := encoded.Encode(value); err != nil {
		return nil, fmt.Errorf("编码 %s 设置失败：%w", key, err)
	}
	replaced := false
	for i := 0; i+1 < len(root.Content); i += 2 {
		if root.Content[i].Value == key {
			encoded.HeadComment = root.Content[i+1].HeadComment
			root.Content[i+1], replaced = &encoded, true
		}
	}
	if !replaced {
		root.Content = append(root.Content, &yaml.Node{Kind: yaml.ScalarNode, Tag: "!!str", Value: key}, &encoded)
	}
	var out bytes.Buffer
	encoder := yaml.NewEncoder(&out)
	encoder.SetIndent(2)
	if err := encoder.Encode(&doc); err != nil {
		return nil, fmt.Errorf("编码 settings.yaml 失败：%w", err)
	}
	if err := encoder.Close(); err != nil {
		return nil, fmt.Errorf("完成 settings.yaml 编码失败：%w", err)
	}
	if _, err := ParseSettings(out.Bytes()); err != nil {
		return nil, err
	}
	return out.Bytes(), nil
}
