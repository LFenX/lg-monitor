// Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor

package store

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/LFenX/lg-monitor/internal/rules"
)

var ErrNoData = errors.New("尚无监控数据，请先运行 lgmon run --role both")

type View struct {
	db         *sql.DB
	now        func() time.Time
	path       string
	cacheStats bool
	eventLogs  bool
	// panels counts panel queries on pooled connections; see QueryParams.
	panels chan struct{}
	// deviceUsageMu caches the latest process/container usage scan per collector so DeviceSnapshot
	// only checks rows newer than the previous call instead of scanning 10 minutes of JSON each poll.
	deviceUsageMu sync.Mutex
	deviceUsage   map[string]cachedDeviceUsage
	// shareMu guards the lazily initialized dedicated share-query pool and cached sqlite_schema names.
	shareMu        sync.Mutex
	shareDB        *sql.DB
	shareNames     map[string]bool
	shareProtected map[string]bool
	shareLoaded    bool
	// storageCacheMu guards 30s TTL + singleflight caches for DBStorageStats and unfiltered ListArchives.
	storageCacheMu sync.Mutex
	dbStatsCache   ttlSingleflight[DBStorageStats]
	archiveCache   ttlSingleflight[archiveListCached]
}

func OpenView(ctx context.Context, path string) (*View, error) {
	return OpenViewWithClock(ctx, path, time.Now)
}

func OpenViewWithClock(ctx context.Context, path string, now func() time.Time) (*View, error) {
	if now == nil {
		return nil, fmt.Errorf("只读查询需要时钟")
	}
	dsn, err := readOnlyDSN(path)
	if err != nil {
		return nil, err
	}
	db, err := sql.Open("sqlite", dsn)
	if err != nil {
		return nil, fmt.Errorf("打开只读监控数据库失败：%w", err)
	}
	db.SetMaxOpenConns(1)
	db.SetMaxIdleConns(1)
	if err := db.PingContext(ctx); err != nil {
		db.Close()
		return nil, fmt.Errorf("连接只读监控数据库失败：%w", err)
	}
	absolute, err := filepath.Abs(path)
	if err != nil {
		db.Close()
		return nil, fmt.Errorf("保存只读数据库路径失败：%w", err)
	}
	var cacheColumns int
	if err := db.QueryRowContext(ctx, "SELECT COUNT(*) FROM pragma_table_info('collectors') WHERE name='cache_max_bytes'").Scan(&cacheColumns); err != nil {
		db.Close()
		return nil, fmt.Errorf("读取只读缓存统计版本失败：%w", err)
	}
	var eventColumns int
	if err := db.QueryRowContext(ctx, "SELECT COUNT(*) FROM pragma_table_info('alerts') WHERE name IN ('source_ts','eventlog')").Scan(&eventColumns); err != nil {
		db.Close()
		return nil, fmt.Errorf("读取告警事件字段版本失败：%w", err)
	}
	return &View{db: db, now: now, path: absolute, cacheStats: cacheColumns != 0, eventLogs: eventColumns == 2, panels: make(chan struct{}, 1)}, nil
}

func readOnlyDSN(path string) (string, error) {
	file, err := os.Open(path)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return "", ErrNoData
		}
		if errors.Is(err, os.ErrPermission) {
			return "", fmt.Errorf("读取服务数据需要以管理员身份运行终端：%w", err)
		}
		return "", fmt.Errorf("读取监控数据库信息失败：%w", err)
	}
	defer file.Close()
	absolute, err := filepath.Abs(path)
	if err != nil {
		return "", fmt.Errorf("解析监控数据库路径失败：%w", err)
	}
	uriPath := filepath.ToSlash(absolute)
	if filepath.VolumeName(absolute) != "" {
		uriPath = "/" + uriPath
	}
	uri := url.URL{Scheme: "file", Path: uriPath}
	uri.RawQuery = url.Values{"mode": {"ro"}, "_pragma": {"query_only(1)", "busy_timeout(5000)", "cache_size(-4000)", "temp_store(MEMORY)"}}.Encode()
	return uri.String(), nil
}

func (v *View) Close() error {
	v.shareMu.Lock()
	shareDB := v.shareDB
	v.shareDB = nil
	v.shareMu.Unlock()
	if shareDB != nil {
		return errors.Join(v.db.Close(), shareDB.Close())
	}
	return v.db.Close()
}

// AllowReaders lets n queries read at once. SQLite in WAL mode serves concurrent readers next to the writer.
// The connections are opened now: opening one while the disk is busy flushing took seconds, and that wait
// otherwise landed on the first page someone opened.
func (v *View) AllowReaders(ctx context.Context, n int) {
	idle := max(0, min(n, 4))
	v.db.SetMaxOpenConns(n)
	v.db.SetMaxIdleConns(idle)
	v.db.SetConnMaxIdleTime(time.Minute)
	v.panels = make(chan struct{}, n)
	held := make([]*sql.Conn, 0, idle)
	for range idle {
		conn, err := v.db.Conn(ctx)
		if err != nil {
			break
		}
		held = append(held, conn)
	}
	for _, conn := range held {
		conn.Close()
	}
}

func (v *View) OpenReplayQueries(ctx context.Context) (rules.ReplayQueryConnection, error) {
	return OpenRuleQueries(ctx, v.path)
}

func (v *View) CurrentTargets(ctx context.Context) ([]TargetRecord, error) {
	return currentTargets(ctx, v.db)
}

type DeliveryReceipt struct {
	OK        bool   `json:"ok"`
	TS        int64  `json:"ts"`
	MessageID string `json:"messageId"`
}

func (v *View) Delivery(ctx context.Context, alertID, state, notifierID string) (DeliveryReceipt, error) {
	if alertID == "" || notifierID == "" || (state != rules.StateFiring && state != rules.StateResolved) {
		return DeliveryReceipt{}, fmt.Errorf("通知查询需要告警、渠道和 firing/resolved 状态")
	}
	var receipt DeliveryReceipt
	err := v.db.QueryRowContext(ctx, `SELECT ts,message_id FROM notifications WHERE alert_id=? AND state=? AND notifier_id=? AND ok=1 ORDER BY ts DESC,rowid DESC LIMIT 1`, alertID, state, notifierID).Scan(&receipt.TS, &receipt.MessageID)
	if errors.Is(err, sql.ErrNoRows) {
		return receipt, nil
	}
	if err != nil {
		return receipt, fmt.Errorf("查询通知成功记录失败：%w", err)
	}
	receipt.OK = true
	return receipt, nil
}

func (v *View) AlertHistory(ctx context.Context, state string, since int64) ([]rules.Alert, error) {
	return v.alertHistory(ctx, nil, state, since, MaxHistoryPoints)
}

// AlertHistoryForTargets queries alerts scoped to specific target IDs using the alerts_target_started index.
// Returns an empty slice without querying SQLite when targetIDs is empty.
func (v *View) AlertHistoryForTargets(ctx context.Context, targetIDs []string, state string, since int64) ([]rules.Alert, error) {
	if len(targetIDs) == 0 {
		return []rules.Alert{}, nil
	}
	unique := slices.Clone(targetIDs)
	slices.Sort(unique)
	unique = slices.Compact(unique)
	return v.alertHistory(ctx, unique, state, since, MaxHistoryPoints)
}

func (v *View) Alerts(ctx context.Context, all bool) ([]rules.Alert, error) {
	state := "all"
	if !all {
		state = "firing"
	}
	return v.alertHistory(ctx, nil, state, 0, 0)
}

func (v *View) alertHistory(ctx context.Context, targetIDs []string, state string, since int64, limit int) ([]rules.Alert, error) {
	eventColumns := `0,'null'`
	if v.eventLogs {
		eventColumns = `source_ts,eventlog`
	}
	query := `SELECT id,rule_id,collector_id,target_id,state,severity,started_at,coalesce(resolved_at,0),coalesce(last_notified_at,0),summary,instance_key,acknowledged_at,notification_at,notification_key,EXISTS(SELECT 1 FROM alert_groups g WHERE g.rule_id=alerts.rule_id AND g.collector_id=alerts.collector_id AND g.target_id=alerts.target_id AND g.instance_key=alerts.instance_key AND g.flapping=1 AND g.changed_at>?),` + eventColumns + ` FROM alerts`
	args := []any{v.now().Add(-10 * time.Minute).UnixMilli()}
	if len(targetIDs) > 0 {
		query += ` WHERE target_id IN (` + strings.Repeat("?,", len(targetIDs)-1) + `?) AND started_at>=?`
		for _, tid := range targetIDs {
			args = append(args, tid)
		}
		args = append(args, since)
	} else {
		query += ` WHERE started_at>=?`
		args = append(args, since)
	}
	if state != "all" {
		query += ` AND state=?`
		args = append(args, state)
	}
	query += ` ORDER BY started_at DESC,id`
	if limit > 0 {
		query += ` LIMIT ?`
		args = append(args, limit+1)
	}
	rows, err := v.db.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, fmt.Errorf("查询告警失败：%w", err)
	}
	defer rows.Close()
	result := make([]rules.Alert, 0)
	for rows.Next() {
		var alert rules.Alert
		var eventlog string
		if err := rows.Scan(&alert.ID, &alert.RuleID, &alert.CollectorID, &alert.TargetID, &alert.State, &alert.Severity, &alert.StartedAt, &alert.ResolvedAt, &alert.LastNotifiedAt, &alert.Summary, &alert.InstanceKey, &alert.AcknowledgedAt, &alert.NotificationAt, &alert.NotificationKey, &alert.Flapping, &alert.SourceTS, &eventlog); err != nil {
			return nil, fmt.Errorf("读取告警失败：%w", err)
		}
		if err := decodeEventLogDetails(eventlog, &alert); err != nil {
			return nil, err
		}
		result = append(result, alert)
		if limit > 0 && len(result) > limit {
			return nil, ErrHistoryTooLarge
		}
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("遍历告警失败：%w", err)
	}
	return result, nil
}
