// Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor

package store

import (
	"context"
	"database/sql"
	"database/sql/driver"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"
	"time"

	"github.com/LFenX/lg-monitor/internal/config"
	"github.com/LFenX/lg-monitor/internal/rules"
	"modernc.org/sqlite"
)

const ShareResultLimit = 16 * 1024 * 1024

var ErrShareDimension = errors.New("这张卡片用到的数据不能按所选主机或目标过滤")
var ErrShareResultSize = errors.New("分享结果超过 16 MiB，请负责人缩小卡片查询")

type shareObject struct {
	collector, target string
	dependencies      []string
}

// Views need their own predicates: an outer CTE does not filter their base tables.
var shareObjects = map[string]shareObject{
	"card_action_events":   {collector: "collector_id", target: "target_id"},
	"collectors":           {collector: "id"},
	"target_status":        {collector: "collector_id", target: "target_id"},
	"probe_results":        {collector: "collector_id", target: "target_id"},
	"process_samples":      {collector: "collector_id", target: "target_id"},
	"script_metrics":       {collector: "collector_id", target: "target_id"},
	"alerts":               {collector: "collector_id", target: "target_id"},
	"system_metrics":       {collector: "collector_id"},
	"disk_metrics":         {collector: "collector_id"},
	"network_metrics":      {collector: "collector_id"},
	"service_status":       {collector: "collector_id"},
	"collector_events":     {collector: "collector_id"},
	"metric_minute":        {collector: "collector_id", target: "target_id"},
	"metric_hour":          {collector: "collector_id", target: "target_id"},
	"probe_minute":         {collector: "collector_id", target: "target_id"},
	"probe_hour":           {collector: "collector_id", target: "target_id"},
	"task_status":          {collector: "collector_id", target: "target_id"},
	"status_hour":          {collector: "collector_id", target: "target_id"},
	"eventlog_events":      {collector: "collector_id"},
	"eventlog_matches":     {collector: "collector_id", target: "name"},
	"inventory_current":    {collector: "collector_id"},
	"inventory_scopes":     {collector: "collector_id"},
	"inventory_snapshots":  {collector: "collector_id"},
	"inventory_changes":    {collector: "collector_id"},
	"v_target_current":     {collector: "collector_id", target: "target_id", dependencies: []string{"target_status"}},
	"v_collectors":         {collector: "collector_id", dependencies: []string{"collectors"}},
	"v_alerts_active":      {collector: "collector_id", target: "target_id", dependencies: []string{"alerts"}},
	"v_probe_certificates": {collector: "collector_id", target: "target_id", dependencies: []string{"probe_results"}},
	"v_eventlog_targets":   {collector: "collector_id", target: "target_id", dependencies: []string{"eventlog_events", "eventlog_matches"}},
}

func shareSQLTokens(query string, names map[string]bool) ([]config.SQLToken, error) {
	if _, err := config.DashboardSQLParameters(query); err != nil {
		return nil, err
	}
	tokens, _ := config.SQLTokens(query)
	for i, t := range tokens {
		name := strings.ToLower(t.Text)
		if (name == "main" || name == "temp") && i+1 < len(tokens) && tokens[i+1].Text == "." {
			return nil, fmt.Errorf("分享查询不能指定 main. 或 temp. 库名")
		}
		if t.Kind != "word" || name != "with" {
			continue
		}
		j := i + 1
		if j < len(tokens) && strings.EqualFold(tokens[j].Text, "recursive") {
			j++
		}
		for j < len(tokens) {
			cteName := strings.ToLower(tokens[j].Text)
			if names[cteName] || strings.HasPrefix(cteName, "__lgmon_") {
				return nil, fmt.Errorf("分享查询不能用保留对象名定义 CTE")
			}
			j++
			if j < len(tokens) && tokens[j].Text == "(" {
				j = shareClosing(tokens, j) + 1
			}
			if j >= len(tokens) || !strings.EqualFold(tokens[j].Text, "as") {
				break
			}
			j++
			if j < len(tokens) && strings.EqualFold(tokens[j].Text, "not") {
				j++
			}
			if j < len(tokens) && strings.EqualFold(tokens[j].Text, "materialized") {
				j++
			}
			if j >= len(tokens) || tokens[j].Text != "(" {
				break
			}
			j = shareClosing(tokens, j) + 1
			if j >= len(tokens) || tokens[j].Text != "," {
				break
			}
			j++
		}
	}
	return tokens, nil
}

func shareClosing(tokens []config.SQLToken, start int) int {
	depth := 0
	for i := start; i < len(tokens); i++ {
		if tokens[i].Kind != "punctuation" {
			continue
		}
		switch tokens[i].Text {
		case "(":
			depth++
		case ")":
			depth--
			if depth == 0 {
				return i
			}
		}
	}
	return len(tokens)
}

func shareAllowed(scope ShareScope) map[string]bool {
	allowed := map[string]bool{}
	for name, object := range shareObjects {
		allowed[name] = (scope.Collectors == nil || object.collector != "") && (scope.Targets == nil || object.target != "")
	}
	return allowed
}

// shareViewHelperOwner maps internal recursive CTEs defined inside allowed dashboard views back
// to their owning view, because SQLite reports the innermost CTE name as the authorizer source.
func shareViewHelperOwner(source string) string {
	switch {
	case strings.HasPrefix(source, "__lgmon_v_target_current_"):
		return "v_target_current"
	case strings.HasPrefix(source, "__lgmon_v_probe_certificates_"):
		return "v_probe_certificates"
	default:
		return ""
	}
}

func denyAllAuthorizer(_ sqlite.AuthorizerActionCode, _, _, _, _ string) sqlite.AuthorizerReturnCode {
	return sqlite.AuthorizerDeny
}

func shareAuthorizer(allowed, names map[string]bool, scoped bool) sqlite.AuthorizerFn {
	return func(action sqlite.AuthorizerActionCode, table, column, database, source string) sqlite.AuthorizerReturnCode {
		table, database, source = strings.ToLower(table), strings.ToLower(database), strings.ToLower(source)
		switch action {
		case sqlite.AuthSelect, sqlite.AuthRecursive:
			return sqlite.AuthorizerOK
		case sqlite.AuthFunction:
			if !slices.Contains([]string{"load_extension", "readfile", "writefile"}, strings.ToLower(column)) {
				return sqlite.AuthorizerOK
			}
		case sqlite.AuthRead:
			if table == "operation_requests" {
				return sqlite.AuthorizerDeny
			}
			if (table == "json_each" || table == "json_tree") && database == "" {
				return sqlite.AuthorizerOK
			}
			if database == "main" {
				if !scoped && names[table] {
					return sqlite.AuthorizerOK
				}
				if allowed[table] && (!scoped || source == table) {
					return sqlite.AuthorizerOK
				}
				if allowed[source] && slices.Contains(shareObjects[source].dependencies, table) {
					return sqlite.AuthorizerOK
				}
				if owner := shareViewHelperOwner(source); owner != "" && allowed[owner] && slices.Contains(shareObjects[owner].dependencies, table) {
					return sqlite.AuthorizerOK
				}
			}
			if database == "" && !names[table] && !strings.HasPrefix(table, "pragma_") && !strings.HasPrefix(table, "sqlite_") {
				return sqlite.AuthorizerOK
			}
		}
		return sqlite.AuthorizerDeny
	}
}

func shareWrap(query string, tokens []config.SQLToken, scope ShareScope, names map[string]bool) (string, []any) {
	if scope.Collectors == nil && scope.Targets == nil {
		return query, nil
	}
	if len(tokens) > 0 && tokens[len(tokens)-1].Kind == "punctuation" && tokens[len(tokens)-1].Text == ";" {
		t := tokens[len(tokens)-1]
		query = query[:t.Start] + query[t.End:]
	}
	args := []any{}
	bound := map[string]bool{}
	predicate := func(column, prefix string, values []string) string {
		if values == nil {
			return "1"
		}
		list := []string{}
		for i, id := range values {
			name := fmt.Sprintf("lgshare_%s%d", prefix, i)
			list = append(list, ":"+name)
			if !bound[name] {
				args = append(args, sql.Named(name, id))
				bound[name] = true
			}
		}
		return `"` + column + `" IN (` + strings.Join(list, ",") + `)`
	}
	ctes := []string{}
	allowed := shareAllowed(scope)
	for name, object := range shareObjects {
		if !names[name] || !allowed[name] {
			continue
		}
		filter := predicate(object.collector, "c", scope.Collectors) + " AND " + predicate(object.target, "t", scope.Targets)
		ctes = append(ctes, `"`+name+`" AS NOT MATERIALIZED (SELECT * FROM main."`+name+`" WHERE `+filter+`)`)
	}
	slices.Sort(ctes)
	if len(ctes) == 0 {
		return query, args
	}
	return "WITH " + strings.Join(ctes, ",\n") + "\nSELECT * FROM (\n" + query + "\n)", args
}

type limitedDiscardWriter struct {
	limit int
	n     int
}

func (w *limitedDiscardWriter) Write(p []byte) (int, error) {
	w.n += len(p)
	if w.n > w.limit {
		return 0, ErrShareResultSize
	}
	return len(p), nil
}

// checkShareResultSize verifies that JSON serialization of result does not exceed limit bytes
// without allocating a contiguous multi-megabyte buffer for the entire result.
func checkShareResultSize(result rules.QueryResult, limit int) error {
	// Exact framing: {"columns":<cols>,"rows":[<r0>,<r1>,...],"truncated":<bool>}
	const baseFrame = len(`{"columns":,"rows":[],"truncated":}`)
	boolLen := len("false")
	if result.Truncated {
		boolLen = len("true")
	}
	counter := limitedDiscardWriter{limit: limit + 1, n: baseFrame + boolLen}
	if counter.n > limit {
		return ErrShareResultSize
	}
	enc := json.NewEncoder(&counter)
	enc.SetEscapeHTML(true)
	if err := enc.Encode(result.Columns); err != nil {
		if errors.Is(err, ErrShareResultSize) {
			return ErrShareResultSize
		}
		return fmt.Errorf("编码分享结果失败：%w", err)
	}
	// json.Encoder.Encode appends a trailing '\n' byte per call.
	counter.n--
	if counter.n > limit {
		return ErrShareResultSize
	}
	if result.Rows == nil {
		// "null" vs "[]" (+2 bytes)
		counter.n += 2
		if counter.n > limit {
			return ErrShareResultSize
		}
		return nil
	}
	for i, row := range result.Rows {
		if i > 0 {
			counter.n++
			if counter.n > limit {
				return ErrShareResultSize
			}
		}
		if err := enc.Encode(row); err != nil {
			if errors.Is(err, ErrShareResultSize) {
				return ErrShareResultSize
			}
			return fmt.Errorf("编码分享结果失败：%w", err)
		}
		counter.n--
		if counter.n > limit {
			return ErrShareResultSize
		}
	}
	return nil
}

func (v *View) shareSchemaAndPool(ctx context.Context) (*sql.DB, map[string]bool, map[string]bool, error) {
	v.shareMu.Lock()
	defer v.shareMu.Unlock()
	if v.shareLoaded && v.shareDB != nil {
		return v.shareDB, v.shareNames, v.shareProtected, nil
	}
	if !v.shareLoaded {
		names := make(map[string]bool, len(shareObjects)+32)
		for name := range shareObjects {
			names[name] = false
		}
		rows, err := v.db.QueryContext(ctx, `SELECT name FROM sqlite_schema WHERE type IN ('table','view')`)
		if err != nil {
			return nil, nil, nil, fmt.Errorf("读取分享授权对象失败：%w", err)
		}
		for rows.Next() {
			var name string
			if err := rows.Scan(&name); err != nil {
				rows.Close()
				return nil, nil, nil, fmt.Errorf("读取分享对象名称失败：%w", err)
			}
			names[strings.ToLower(name)] = true
		}
		iterErr := rows.Err()
		rows.Close()
		if iterErr != nil {
			return nil, nil, nil, fmt.Errorf("读取分享对象名称失败：%w", iterErr)
		}
		protected := make(map[string]bool, len(names))
		for name := range names {
			protected[name] = true
		}
		v.shareNames = names
		v.shareProtected = protected
		v.shareLoaded = true
	}
	if v.shareDB == nil {
		dsn, err := readOnlyDSN(v.path)
		if err != nil {
			return nil, nil, nil, err
		}
		dedicated := &sqlite.Driver{}
		// Fail closed: every physical connection in the share pool starts with deny-all until
		// QueryShare checks it out and installs that request's scope-specific authorizer.
		dedicated.RegisterConnectionHook(func(connection sqlite.ExecQuerierContext, _ string) error {
			registerer, ok := connection.(sqlite.AuthorizerRegisterer)
			if !ok {
				return fmt.Errorf("SQLite 驱动不支持分享授权回调")
			}
			if err := registerer.RegisterAuthorizer(denyAllAuthorizer); err != nil {
				return fmt.Errorf("注册分享默认授权回调失败：%w", err)
			}
			return nil
		})
		db := sql.OpenDB(ruleConnector{driver: dedicated, dsn: dsn})
		db.SetMaxOpenConns(4)
		db.SetMaxIdleConns(2)
		db.SetConnMaxIdleTime(time.Minute)
		v.shareDB = db
	}
	return v.shareDB, v.shareNames, v.shareProtected, nil
}

func (v *View) QueryShare(parent context.Context, query string, scope ShareScope, params map[string]any) (rules.QueryResult, error) {
	if err := scope.Validate(); err != nil {
		return rules.QueryResult{}, err
	}
	if err := parent.Err(); err != nil {
		return rules.QueryResult{}, err
	}
	ctx, cancel := context.WithTimeout(parent, QueryBudget)
	defer cancel()
	shareDB, names, protected, err := v.shareSchemaAndPool(ctx)
	if err != nil {
		return rules.QueryResult{}, err
	}
	tokens, err := shareSQLTokens(query, protected)
	if err != nil {
		return rules.QueryResult{}, err
	}
	wrapped, args := shareWrap(query, tokens, scope, names)
	for name, value := range params {
		if !slices.Contains([]string{"from", "to", "collector"}, name) {
			return rules.QueryResult{}, fmt.Errorf("分享不接受此查询参数")
		}
		args = append(args, sql.Named(name, value))
	}
	conn, err := shareDB.Conn(ctx)
	if err != nil {
		return rules.QueryResult{}, fmt.Errorf("打开分享只读连接失败：%w", err)
	}
	allowed := shareAllowed(scope)
	scoped := scope.Collectors != nil || scope.Targets != nil
	if err := conn.Raw(func(driverConn any) error {
		registerer, ok := driverConn.(sqlite.AuthorizerRegisterer)
		if !ok {
			return fmt.Errorf("SQLite 驱动不支持分享授权回调")
		}
		if err := registerer.RegisterAuthorizer(shareAuthorizer(allowed, names, scoped)); err != nil {
			return fmt.Errorf("注册分享授权回调失败：%w", err)
		}
		return nil
	}); err != nil {
		_ = conn.Close()
		return rules.QueryResult{}, err
	}
	defer func() {
		// Reset to fail-closed deny-all before returning the physical connection to the pool.
		_ = conn.Raw(func(driverConn any) error {
			registerer, ok := driverConn.(sqlite.AuthorizerRegisterer)
			if !ok {
				return driver.ErrBadConn
			}
			if err := registerer.RegisterAuthorizer(denyAllAuthorizer); err != nil {
				return driver.ErrBadConn
			}
			return nil
		})
		_ = conn.Close()
	}()
	result, err := queryReadOnly(ctx, conn, wrapped, QueryLimit, args...)
	if err != nil {
		if strings.Contains(err.Error(), "authoriz") || strings.Contains(err.Error(), "prohibited") {
			return rules.QueryResult{}, fmt.Errorf("分享数据授权被拒绝：%w", errors.Join(ErrShareDimension, err))
		}
		return rules.QueryResult{}, err
	}
	if err := checkShareResultSize(result, ShareResultLimit); err != nil {
		return rules.QueryResult{}, err
	}
	return result, nil
}
