// Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor

package notify

import (
	"context"
	"encoding/xml"
	"fmt"
	"log/slog"
	"net/url"
	"strings"
	"time"
)

type Toast struct {
	Title         string
	Message       string
	Lines         []string
	Attribution   string
	Tone          string // brand | critical | warning | info | resolved
	Tag           string // replaces prior notification with same Tag+Group in Windows Action Center
	Group         string
	Silent        bool
	Sound         string // auto | default | reminder | im | silent
	SuppressPopup bool   // delivers silently into Action Center without popping a banner
	ExpireSeconds int
	LaunchURL     string
	ActionLabel   string
	ActionURL     string
}

type ToastPayload struct {
	XML           []byte
	Tone          string
	Tag           string
	Group         string
	SuppressPopup bool
	ExpireSeconds int
}

type ToastResult struct {
	Skipped bool
	Reason  string
}

type ToastPlatform interface {
	Deliver(context.Context, []byte) (ToastResult, error)
}

type richToastPlatform interface {
	DeliverRich(context.Context, ToastPayload) (ToastResult, error)
}

type structuredToastPlatform interface {
	DeliverToast(context.Context, Toast) (ToastResult, error)
}

type ToastClient interface {
	Show(context.Context, Toast) (ToastResult, error)
}

type ToastOptions struct {
	Platform ToastPlatform
	Logger   *slog.Logger
}

type toastClient struct{ options ToastOptions }

func NewToastClient(options ToastOptions) ToastClient {
	if options.Platform == nil {
		options.Platform = nativeToastPlatform()
	}
	if options.Logger == nil {
		options.Logger = slog.Default()
	}
	return &toastClient{options: options}
}

func truncateToastRunes(value string, limit int) string {
	if limit <= 0 {
		return ""
	}
	runes := []rune(value)
	if len(runes) > limit {
		if limit == 1 {
			return "…"
		}
		return string(runes[:limit-1]) + "…"
	}
	return value
}

func safeToastURL(raw string) string {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" || strings.ContainsAny(trimmed, "\r\n\t\x00") {
		return ""
	}
	parsed, err := url.Parse(trimmed)
	if err != nil || parsed.Host == "" {
		return ""
	}
	scheme := strings.ToLower(parsed.Scheme)
	if scheme != "http" && scheme != "https" {
		return ""
	}
	return parsed.String()
}

func sanitizeToastKey(raw string, limit int) string {
	var b strings.Builder
	for _, r := range raw {
		if (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') || (r >= '0' && r <= '9') || r == '-' || r == '_' {
			b.WriteRune(r)
			if b.Len() >= limit {
				break
			}
		}
	}
	return b.String()
}

func toastAudioURI(sound string) string {
	switch strings.ToLower(strings.TrimSpace(sound)) {
	case "reminder":
		return "ms-winsoundevent:Notification.Reminder"
	case "im":
		return "ms-winsoundevent:Notification.IM"
	case "mail":
		return "ms-winsoundevent:Notification.Mail"
	case "default":
		return "ms-winsoundevent:Notification.Default"
	default:
		return ""
	}
}

type toastXMLNode struct {
	XMLName        xml.Name         `xml:"toast"`
	ActivationType string           `xml:"activationType,attr,omitempty"`
	Launch         string           `xml:"launch,attr,omitempty"`
	Duration       string           `xml:"duration,attr,omitempty"`
	Visual         toastVisualNode  `xml:"visual"`
	Actions        *toastActionsXML `xml:"actions,omitempty"`
	Audio          *toastAudioXML   `xml:"audio,omitempty"`
}

type toastVisualNode struct {
	Binding toastBindingNode `xml:"binding"`
}

type toastBindingNode struct {
	Template string          `xml:"template,attr"`
	Image    *toastImageXML  `xml:"image,omitempty"`
	Text     []toastTextNode `xml:"text"`
}

type toastImageXML struct {
	Placement string `xml:"placement,attr"`
	HintCrop  string `xml:"hint-crop,attr,omitempty"`
	Src       string `xml:"src,attr"`
}

type toastTextNode struct {
	Placement string `xml:"placement,attr,omitempty"`
	HintStyle string `xml:"hint-style,attr,omitempty"`
	MaxLines  int    `xml:"hint-maxLines,attr,omitempty"`
	Value     string `xml:",chardata"`
}

type toastActionsXML struct {
	Action []toastActionXML `xml:"action"`
}

type toastActionXML struct {
	Content        string `xml:"content,attr"`
	ActivationType string `xml:"activationType,attr"`
	Arguments      string `xml:"arguments,attr"`
}

type toastAudioXML struct {
	Src    string `xml:"src,attr,omitempty"`
	Silent string `xml:"silent,attr,omitempty"`
}

func buildToastXML(value Toast) ([]byte, error) {
	doc := toastXMLNode{
		Visual: toastVisualNode{
			Binding: toastBindingNode{Template: "ToastGeneric"},
		},
	}
	rich := value.Tone != "" || len(value.Lines) > 0 || value.Attribution != "" || value.LaunchURL != "" || value.ActionLabel != ""
	if launch := safeToastURL(value.LaunchURL); launch != "" {
		doc.ActivationType = "protocol"
		doc.Launch = launch
	}
	if rich {
		doc.Visual.Binding.Image = &toastImageXML{
			Placement: "appLogoOverride",
			HintCrop:  "none",
			Src:       toastLogoPlaceholder,
		}
		doc.Visual.Binding.Text = append(doc.Visual.Binding.Text, toastTextNode{
			MaxLines: 1,
			Value:    truncateToastRunes(value.Title, 128),
		})
		if len(value.Lines) > 0 {
			for i, line := range value.Lines {
				trimmed := strings.TrimSpace(line)
				if trimmed == "" {
					continue
				}
				maxLines := 2
				if i > 0 {
					maxLines = 1
				}
				doc.Visual.Binding.Text = append(doc.Visual.Binding.Text, toastTextNode{
					MaxLines: maxLines,
					Value:    truncateToastRunes(trimmed, 320),
				})
				if len(doc.Visual.Binding.Text) >= 4 {
					break
				}
			}
		} else if strings.TrimSpace(value.Message) != "" {
			doc.Visual.Binding.Text = append(doc.Visual.Binding.Text, toastTextNode{
				MaxLines: 3,
				Value:    truncateToastRunes(value.Message, 1024),
			})
		}
		if attr := strings.TrimSpace(value.Attribution); attr != "" {
			doc.Visual.Binding.Text = append(doc.Visual.Binding.Text, toastTextNode{
				Placement: "attribution",
				Value:     truncateToastRunes(attr, 128),
			})
		}
		if actionURL := safeToastURL(value.ActionURL); actionURL != "" && strings.TrimSpace(value.ActionLabel) != "" {
			doc.Actions = &toastActionsXML{
				Action: []toastActionXML{{
					Content:        truncateToastRunes(strings.TrimSpace(value.ActionLabel), 32),
					ActivationType: "protocol",
					Arguments:      actionURL,
				}},
			}
		}
	} else {
		doc.Visual.Binding.Text = []toastTextNode{
			{Value: truncateToastRunes(value.Title, 128)},
			{Value: truncateToastRunes(value.Message, 1024)},
		}
	}
	if value.Silent || strings.EqualFold(strings.TrimSpace(value.Sound), "silent") {
		doc.Audio = &toastAudioXML{Silent: "true"}
	} else if uri := toastAudioURI(value.Sound); uri != "" {
		doc.Audio = &toastAudioXML{Src: uri}
	}
	data, err := xml.Marshal(doc)
	if err != nil {
		return nil, fmt.Errorf("编码 Windows 通知失败：%w", err)
	}
	return data, nil
}

func (c *toastClient) Show(parent context.Context, value Toast) (ToastResult, error) {
	if strings.TrimSpace(value.Title) == "" {
		return ToastResult{}, fmt.Errorf("Windows 通知标题不能为空")
	}
	data, err := buildToastXML(value)
	if err != nil {
		return ToastResult{}, err
	}
	ctx, cancel := context.WithTimeout(parent, 30*time.Second)
	defer cancel()
	var result ToastResult
	if structured, ok := c.options.Platform.(structuredToastPlatform); ok {
		result, err = structured.DeliverToast(ctx, value)
	} else if rich, ok := c.options.Platform.(richToastPlatform); ok {
		result, err = rich.DeliverRich(ctx, ToastPayload{
			XML:           data,
			Tone:          normalizeToastTone(value.Tone),
			Tag:           sanitizeToastKey(value.Tag, 64),
			Group:         sanitizeToastKey(value.Group, 64),
			SuppressPopup: value.SuppressPopup,
			ExpireSeconds: value.ExpireSeconds,
		})
	} else {
		result, err = c.options.Platform.Deliver(ctx, data)
	}
	if result.Skipped {
		c.options.Logger.Warn("Windows notification skipped", "reason", result.Reason)
	}
	return result, err
}
