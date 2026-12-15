// Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor

package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"os"
	"os/signal"
	"time"

	"github.com/LFenX/lg-monitor/internal/androidrt"
	"github.com/LFenX/lg-monitor/internal/api"
	"github.com/LFenX/lg-monitor/internal/config"
	"github.com/LFenX/lg-monitor/internal/secrets"
	"github.com/spf13/cobra"
)

var (
	version   = "dev"
	commit    = "unknown"
	buildTime = "unknown"
)

func main() {
	androidrt.Init()
	// Explorer and Start menu launch lgmon with no command, which opens the app window.
	cobra.MousetrapHelpText = ""
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt)
	code := executeContext(ctx, os.Args[1:], os.Stdout, os.Stderr)
	stop()
	os.Exit(code)
}

type usageError struct{ error }

func (e *usageError) Unwrap() error { return e.error }

type reportedError struct{ error }

func (e *reportedError) Unwrap() error { return e.error }

func noArgs(cmd *cobra.Command, args []string) error {
	if err := cobra.NoArgs(cmd, args); err != nil {
		return &usageError{err}
	}
	return nil
}

func execute(args []string, stdout, stderr io.Writer) int {
	return executeContext(context.Background(), args, stdout, stderr)
}

func executeContext(ctx context.Context, args []string, stdout, stderr io.Writer) int {
	root := newRootCommand()
	root.SetArgs(args)
	root.SetOut(stdout)
	root.SetErr(stderr)
	if command, err := root.ExecuteContextC(ctx); err != nil {
		var reported *reportedError
		if errors.As(err, &reported) {
			return 1
		}
		var usage *usageError
		if commandJSON(command) {
			code := "command_failed"
			if errors.As(err, &usage) {
				code = "usage_error"
			}
			output := stdout
			if command != nil && command.Name() == "mcp" {
				output = stderr
			}
			_ = json.NewEncoder(output).Encode(map[string]any{"error": map[string]string{"code": code, "message": err.Error()}})
			return 1
		}
		if errors.As(err, &usage) {
			fmt.Fprintf(stderr, "参数或用法错误，请运行 lgmon --help 查看用法：%v\n", err)
		} else {
			fmt.Fprintf(stderr, "命令执行失败：%v\n", err)
		}
		return 1
	}
	return 0
}

func newRootCommand() *cobra.Command {
	if fixture := installerFixtureRootCommand(); fixture != nil {
		return fixture
	}
	var home, logLevel string
	root := &cobra.Command{
		Use:           "lgmon",
		Short:         "Windows 服务监控",
		SilenceErrors: true,
		SilenceUsage:  true,
		CompletionOptions: cobra.CompletionOptions{
			DisableDefaultCmd: true,
		},
		PersistentPreRunE: func(cmd *cobra.Command, args []string) error {
			var level slog.Level
			if err := level.UnmarshalText([]byte(logLevel)); err != nil {
				return &usageError{fmt.Errorf("日志级别 %q 无效，请使用 debug、info、warn 或 error：%w", logLevel, err)}
			}
			slog.SetDefault(slog.New(slog.NewTextHandler(cmd.ErrOrStderr(), &slog.HandlerOptions{Level: level})))
			return nil
		},
	}
	root.Args = noArgs
	root.RunE = func(cmd *cobra.Command, _ []string) error {
		// Scripts asking for --json still get the command list; only a person opening lgmon gets its window.
		if commandJSON(cmd) {
			return cmd.Help()
		}
		if !cmd.Flags().Changed("home") && os.Getenv("LGMON_HOME") == "" {
			if executable, err := os.Executable(); err == nil {
				if installed := installedLaunchHome(executable); installed != "" {
					if resolved, ok := config.ResolveHome(installed); ok {
						home = resolved
					} else {
						home = installed
					}
				}
			}
		}
		return openLgmon(cmd, home, defaultOpenDependencies(nativeRun))
	}
	root.SetFlagErrorFunc(func(cmd *cobra.Command, err error) error { return &usageError{err} })
	root.PersistentFlags().StringVar(&home, "home", defaultHome(), "配置、数据和日志的根目录（可通过 LGMON_HOME 设置）")
	root.PersistentFlags().StringVar(&logLevel, "log-level", "info", "日志级别：debug、info、warn、error")
	root.PersistentFlags().Bool("json", false, "以 JSON 输出结果或命令帮助")
	root.AddCommand(newConfigCommand())
	root.AddCommand(newSecretCommand(secrets.New))
	root.AddCommand(newAssistantCommand(secrets.New))
	root.AddCommand(newTemplateCommand())
	root.AddCommand(newFeishuCommand(defaultFeishuDependencies()))
	root.AddCommand(newRunCommand(nativeRun))
	serviceDeps := defaultServiceDependencies()
	root.AddCommand(newInstallCommand(serviceDeps), newUninstallCommand(serviceDeps), newServiceCommand(serviceDeps))
	root.AddCommand(newSetupCommand(defaultSetupDependencies()))
	root.AddCommand(newUpdateCommand(defaultUpdateDependencies()))
	root.AddCommand(newPairCommand(defaultPairDependencies()))
	root.AddCommand(newCollectorsCommand(defaultPairDependencies()))
	root.AddCommand(newStatusCommand(openStatus))
	alertsCommand := newAlertsCommand(openStatus)
	alertsCommand.AddCommand(newAckCommand(openRuleControls))
	root.AddCommand(alertsCommand, newSilenceCommand(openRuleControls))
	root.AddCommand(newNotifyCommand(openPauseControls))
	root.AddCommand(newTrayCommand(defaultTrayDependencies()))
	root.AddCommand(newRulesCommand(time.Now, openReplay))
	root.AddCommand(newTokenCommand(defaultTokenDependencies()))
	root.AddCommand(newJobCommand(defaultJobKeyDependencies()))
	root.AddCommand(newQueryCommand(openQuery, time.Now))
	root.AddCommand(newMetricsCommand(openMetrics))
	root.AddCommand(newStorageCommand())
	root.AddCommand(newDiagnoseCommand(openDiagnostic))
	root.AddCommand(newTeamCommand(callTeam), newShareCommand(callTeam), newLANCommand(callTeam))
	root.AddCommand(newTargetsCommand(nativeTargetSources))
	root.AddCommand(newMCPCommand(runMCP, func() string { return os.Getenv("LGMON_TOKEN") }, processAncestors))
	root.AddCommand(newImportCommand(defaultImportDependencies()))
	root.AddCommand(newOperationsCommand(nil, func(address string) (api.MCPCaller, error) {
		return api.NewMCPHTTPClient(api.MCPHTTPClientOptions{BaseURL: address, Token: os.Getenv("LGMON_TOKEN")})
	}))
	agentCommand := newAgentCommand(defaultAgentDependencies())
	agentCommand.AddCommand(newConnectCommand(defaultTokenDependencies(), defaultAgentDependencies(), time.Now))
	root.AddCommand(agentCommand)
	var versionJSON bool
	versionCommand := &cobra.Command{
		Use:   "version",
		Short: "显示版本号、提交号和构建时间",
		Args:  noArgs,
		RunE: func(cmd *cobra.Command, args []string) error {
			if versionJSON {
				return json.NewEncoder(cmd.OutOrStdout()).Encode(struct {
					Version   string `json:"version"`
					Commit    string `json:"commit"`
					BuildTime string `json:"buildTime"`
				}{version, commit, buildTime})
			}
			if _, err := fmt.Fprintf(cmd.OutOrStdout(), "版本：%s\n提交：%s\n构建时间：%s\n", version, commit, buildTime); err != nil {
				return fmt.Errorf("输出版本信息失败：%w", err)
			}
			return nil
		},
	}
	versionCommand.Flags().BoolVar(&versionJSON, "json", false, "输出版本、提交和构建时间 JSON")
	root.AddCommand(versionCommand)
	installJSONHelp(root)
	return root
}

func defaultHome() string {
	if home := os.Getenv("LGMON_HOME"); home != "" {
		return home
	}
	base := config.DefaultBaseHome()
	if resolved, ok := config.ResolveHome(base); ok {
		return resolved
	}
	return base
}
