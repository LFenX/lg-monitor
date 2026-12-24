// Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor

package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"path/filepath"
	"reflect"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/LFenX/lg-monitor/internal/collector"
	"github.com/LFenX/lg-monitor/internal/config"
	"github.com/LFenX/lg-monitor/internal/notify"
	"github.com/LFenX/lg-monitor/internal/pipeline"
	"github.com/LFenX/lg-monitor/internal/rules"
)

func explainPlan(t *testing.T, db *sql.DB, query string, args ...any) string {
	t.Helper()
	rows, err := db.QueryContext(context.Background(), "EXPLAIN QUERY PLAN "+query, args...)
	if err != nil {
		t.Fatalf("EXPLAIN QUERY PLAN failed for %q: %v", query, err)
	}
	defer rows.Close()
	var sb strings.Builder
	for rows.Next() {
		var id, parent, unused int
		var detail string
		if err := rows.Scan(&id, &parent, &unused, &detail); err != nil {
			t.Fatal(err)
		}
		sb.WriteString(detail)
		sb.WriteByte('\n')
	}
	if err := rows.Err(); err != nil {
		t.Fatal(err)
	}
	return sb.String()
}

func TestMigration028IndexesViewsAndQueryPlans(t *testing.T) {
	ctx := context.Background()
	now := time.UnixMilli(2_000_000_000_000)
	s := openStore(t, Options{Now: func() time.Time { return now }, DisableMaintenance: true})

	// 1. Verify expected new indexes exist and dropped duplicate/prefix indexes do not.
	indexes := map[string]bool{}
	rows, err := s.db.QueryContext(ctx, `SELECT name FROM sqlite_schema WHERE type='index'`)
	if err != nil {
		t.Fatal(err)
	}
	for rows.Next() {
		var name string
		if err := rows.Scan(&name); err != nil {
			rows.Close()
			t.Fatal(err)
		}
		indexes[name] = true
	}
	rows.Close()

	for _, want := range []string{
		"notifications_ts",
		"alerts_started_at",
		"alerts_target_started",
		"probe_minute_target_ts",
		"probe_hour_target_ts",
	} {
		if !indexes[want] {
			t.Errorf("expected index %s to exist after migration 028", want)
		}
	}
	for _, dropped := range []string{
		"metric_minute_source_ts",
		"probe_minute_ts",
		"probe_results_target_time",
		"alerts_state",
	} {
		if indexes[dropped] {
			t.Errorf("expected redundant index %s to be dropped by migration 028", dropped)
		}
	}

	// 2. Verify collector_inbox.gap_from column exists with NOT NULL DEFAULT 0.
	var colName, colType string
	var notNull int
	var dflt sql.NullString
	if err := s.db.QueryRowContext(ctx, `SELECT name,type,"notnull",dflt_value FROM pragma_table_info('collector_inbox') WHERE name='gap_from'`).Scan(&colName, &colType, &notNull, &dflt); err != nil {
		t.Fatalf("collector_inbox.gap_from missing: %v", err)
	}
	if notNull != 1 || !dflt.Valid || dflt.String != "0" {
		t.Fatalf("collector_inbox.gap_from definition unexpected: type=%s notNull=%d default=%+v", colType, notNull, dflt)
	}

	// 3. Seed representative rows so ANALYZE / query planner sees realistic table contents.
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		t.Fatal(err)
	}
	for c := 1; c <= 2; c++ {
		cid := fmt.Sprintf("host-%d", c)
		for i := 0; i < 40; i++ {
			ts := now.Add(-time.Duration(40-i) * time.Minute).UnixMilli()
			if _, err := tx.ExecContext(ctx, `INSERT INTO target_status(collector_id,target_id,ts,state,detail) VALUES(?,'web',?,'up','{}')`, cid, ts); err != nil {
				t.Fatal(err)
			}
			var notAfter any
			var subj string
			if i%5 == 0 {
				notAfter = ts + int64(30*24*time.Hour/time.Millisecond)
				subj = fmt.Sprintf("cert-%s-%d", cid, i)
			}
			if _, err := tx.ExecContext(ctx, `INSERT INTO probe_results(collector_id,target_id,probe,ts,ok,latency_ms,error,type,message,tls_not_after,tls_subject) VALUES(?,'web','0',?,1,12,'','http','',?,?)`, cid, ts, notAfter, subj); err != nil {
				t.Fatal(err)
			}
			if _, err := tx.ExecContext(ctx, `INSERT INTO probe_minute(collector_id,target_id,probe,ts,samples,successes,latency_sum) VALUES(?,'web','0',?,1,1,12)`, cid, ts); err != nil {
				t.Fatal(err)
			}
			if _, err := tx.ExecContext(ctx, `INSERT INTO service_status(collector_id,name,ts,state,start_type,pid,detail) VALUES(?,'SvcDemo',?,'running','auto',100,'{}')`, cid, ts); err != nil {
				t.Fatal(err)
			}
			if _, err := tx.ExecContext(ctx, `INSERT INTO alerts(id,rule_id,collector_id,target_id,state,severity,started_at,resolved_at,summary) VALUES(?, 'r1', ?, 'web', 'resolved', 'warning', ?, ?, 's')`, fmt.Sprintf("a-%d-%d", c, i), cid, ts, ts+1000); err != nil {
				t.Fatal(err)
			}
			if _, err := tx.ExecContext(ctx, `INSERT INTO notifications(id,alert_id,notifier_id,template,ts,ok,error,message_id) VALUES(?, ?, 'n1', '', ?, 1, '', '')`, fmt.Sprintf("n-%d-%d", c, i), fmt.Sprintf("a-%d-%d", c, i), ts); err != nil {
				t.Fatal(err)
			}
		}
		// Tie-breaker row for v_probe_certificates at identical timestamp.
		lastCertTS := now.Add(-5 * time.Minute).UnixMilli()
		if _, err := tx.ExecContext(ctx, `INSERT INTO probe_results(collector_id,target_id,probe,ts,ok,latency_ms,error,type,message,tls_not_after,tls_subject) VALUES(?,'web','0',?,1,12,'','http','',?,?)`, cid, lastCertTS, lastCertTS+999999, "tie-winner-"+cid); err != nil {
			t.Fatal(err)
		}
	}
	if err := tx.Commit(); err != nil {
		t.Fatal(err)
	}

	view, err := OpenViewWithClock(ctx, s.path, func() time.Time { return now })
	if err != nil {
		t.Fatal(err)
	}
	defer view.Close()

	// 4. Verify v_target_current & v_probe_certificates query plans avoid full table scans.
	if plan := explainPlan(t, view.db, `SELECT collector_id,target_id,ts,state,detail FROM v_target_current`); strings.Contains(plan, "SCAN target_status") {
		t.Fatalf("v_target_current still performs full table scan:\n%s", plan)
	}
	if plan := explainPlan(t, view.db, `SELECT collector_id,target_id,probe,ts,tls_not_after,tls_subject FROM v_probe_certificates`); strings.Contains(plan, "SCAN probe_results") {
		t.Fatalf("v_probe_certificates still performs full table scan:\n%s", plan)
	}

	// Verify v_probe_certificates returns exact tie-breaker winners.
	certRes, err := view.Query(ctx, `SELECT collector_id,target_id,probe,tls_subject FROM v_probe_certificates ORDER BY collector_id`)
	if err != nil || len(certRes.Rows) != 2 || certRes.Rows[0][3] != "tie-winner-host-1" || certRes.Rows[1][3] != "tie-winner-host-2" {
		t.Fatalf("v_probe_certificates mismatch: %+v err=%v", certRes, err)
	}

	// 5. Verify probe_minute 1m range query uses probe_minute_target_ts without temp B-tree sort.
	pmPlan := explainPlan(t, view.db, `SELECT probe,ts,samples,successes,latency_sum FROM probe_minute WHERE collector_id=? AND target_id=? AND ts>=? AND ts<=? ORDER BY ts,probe LIMIT 100`, "host-1", "web", 0, now.UnixMilli())
	if !strings.Contains(pmPlan, "probe_minute_target_ts") || strings.Contains(pmPlan, "USE TEMP B-TREE") {
		t.Fatalf("probe_minute range query did not use probe_minute_target_ts cleanly:\n%s", pmPlan)
	}

	// 6. Verify alerts_started_at, alerts_target_started, notifications_ts plans.
	if plan := explainPlan(t, view.db, `SELECT id FROM alerts WHERE started_at>=? ORDER BY started_at DESC`, now.Add(-10*time.Minute).UnixMilli()); !strings.Contains(plan, "alerts_started_at") {
		t.Fatalf("alerts started_at query did not use alerts_started_at:\n%s", plan)
	}
	if plan := explainPlan(t, view.db, `SELECT id FROM alerts WHERE target_id IN (?,?) AND started_at>=?`, "web", "api", now.Add(-10*time.Minute).UnixMilli()); !strings.Contains(plan, "alerts_target_started") {
		t.Fatalf("alerts target query did not use alerts_target_started:\n%s", plan)
	}
	if plan := explainPlan(t, view.db, `SELECT rowid FROM notifications WHERE ts<?`, now.Add(-10*time.Minute).UnixMilli()); !strings.Contains(plan, "notifications_ts") {
		t.Fatalf("notifications ts query did not use notifications_ts:\n%s", plan)
	}

	// 7. Verify readArchivableRows ORDER BY ts ASC, rowid ASC uses ts index without temp B-tree.
	archPlan := explainPlan(t, view.db, `SELECT rowid,collector_id,target_id,ts,state,detail FROM target_status WHERE ts<? ORDER BY ts ASC, rowid ASC LIMIT 100`, now.UnixMilli())
	if !strings.Contains(archPlan, "target_status_time") || strings.Contains(archPlan, "USE TEMP B-TREE") {
		t.Fatalf("archivable target_status scan did not avoid temp B-tree:\n%s", archPlan)
	}

	// 8. Verify rule_query sargable predicates on rollup tables use ts indexes instead of full scans.
	rq, err := OpenRuleQueries(ctx, s.path)
	if err != nil {
		t.Fatal(err)
	}
	defer rq.Close()
	wrapped, err := ruleSQL(`SELECT count(*) AS key FROM metric_minute WHERE ts >= 100`)
	if err != nil {
		t.Fatal(err)
	}
	rulePlan := explainPlan(t, rq.db, wrapped, sql.Named("now", now.UnixMilli()))
	if strings.Contains(rulePlan, "SCAN metric_minute") {
		t.Fatalf("sargable metric_minute rule predicate still scanned table:\n%s", rulePlan)
	}
}

func TestRollupStatusStreamingParityAndSetHealthTargetsNoOp(t *testing.T) {
	ctx := context.Background()
	now := time.UnixMilli(2_000_000_000_000)
	s := openStore(t, Options{Now: func() time.Time { return now }, DisableMaintenance: true})

	hour := floorBucket(now.UnixMilli(), hourMS)
	prevHour := hour - hourMS

	exec := func(q string, args ...any) {
		t.Helper()
		if _, err := s.db.ExecContext(ctx, q, args...); err != nil {
			t.Fatal(err)
		}
	}

	// Active process target ("web"): 59999ms transient down (becomes up), 60000ms confirmed down,
	// down run straddling hour boundary, unknown sample, and gap-broken short down.
	for _, pt := range []struct {
		cid   string
		ts    int64
		state string
	}{
		{"c1", prevHour + 10_000, "up"},
		{"c1", prevHour + 20_000, "down"},
		{"c1", prevHour + 40_000, "down"},
		{"c1", prevHour + 79_999, "up"}, // 59999ms -> flipped to up
		{"c1", prevHour + 3_570_000, "down"},
		{"c1", prevHour + 3_590_000, "down"},
		{"c1", hour + 10_000, "down"},
		{"c1", hour + 30_000, "up"}, // 60000ms straddling hour boundary -> stays down!
		{"c1", hour + 120_000, "unknown"},
		{"c2", hour + 5_000, "down"},
		{"c2", hour + 100_000, "down"}, // >30s gap breaks run; each lasts 30s < 60s -> up
		{"c2", hour + 110_000, "up"},
	} {
		exec(`INSERT INTO target_status(collector_id,target_id,ts,state,detail) VALUES(?,'web',?,?,'{}')`, pt.cid, pt.ts, pt.state)
	}

	// Active task target ("nightly"): decoy target_status must be ignored, task_status used with 3m gap.
	exec(`INSERT INTO target_status(collector_id,target_id,ts,state,detail) VALUES('c1','nightly',?,'up','{}')`, hour+1000)
	exec(`INSERT INTO task_status(collector_id,target_id,ts,state,detail) VALUES('c1','nightly',?,'down','{}')`, hour+2000)
	exec(`INSERT INTO task_status(collector_id,target_id,ts,state,detail) VALUES('c1','nightly',?,'up','{}')`, hour+200_000)

	// Active probe-only target ("pinger"): 2 probes at identical ts where one fails -> down; confirmed >60s.
	for _, pt := range []struct {
		probe string
		ts    int64
		ok    int
	}{
		{"0", hour + 10_000, 1},
		{"1", hour + 10_000, 0}, // mixed at same ts -> down
		{"0", hour + 40_000, 0},
		{"0", hour + 75_000, 0},
		{"0", hour + 90_000, 1},
	} {
		exec(`INSERT INTO probe_results(collector_id,target_id,probe,ts,ok,latency_ms) VALUES('c1','pinger',?,?,?,10)`, pt.probe, pt.ts, pt.ok)
	}
	// Stale decoy in target_status for probe-only target must be ignored.
	exec(`INSERT INTO target_status(collector_id,target_id,ts,state,detail) VALUES('c1','pinger',?,'up','{}')`, hour+10_000)

	// Retired targets in both target_status and task_status.
	exec(`INSERT INTO target_status(collector_id,target_id,ts,state,detail) VALUES('c1','retired-svc',?,'up','{}')`, hour+5000)
	exec(`INSERT INTO target_status(collector_id,target_id,ts,state,detail) VALUES('c1','retired-svc',?,'down','{}')`, hour+15000)
	exec(`INSERT INTO target_status(collector_id,target_id,ts,state,detail) VALUES('c1','retired-svc',?,'down','{}')`, hour+45000)
	exec(`INSERT INTO target_status(collector_id,target_id,ts,state,detail) VALUES('c1','retired-svc',?,'down','{}')`, hour+75000)
	exec(`INSERT INTO target_status(collector_id,target_id,ts,state,detail) VALUES('c1','retired-svc',?,'up','{}')`, hour+85000)
	exec(`INSERT INTO task_status(collector_id,target_id,ts,state,detail) VALUES('c2','retired-task',?,'down','{}')`, hour+6000)

	healthTargets := []config.Target{
		{ID: "web", Match: config.Match{Process: "web.exe"}},
		{ID: "nightly", Task: `\fake\nightly`},
		{ID: "pinger", Probes: []config.Probe{{Type: "http", URL: "https://example.invalid", Interval: "20s", Timeout: "5s"}}},
	}
	s.SetTaskWatches([]TaskWatch{{Target: "nightly", Collector: "c1", Task: `\fake\nightly`}})
	s.SetHealthTargets(healthTargets)

	// Compute reference result using the legacy SQL formula directly.
	raw := s.retention.Raw
	start := floorBucket(now.UnixMilli()-raw.Milliseconds(), hourMS) + hourMS
	lookbackSpan := max(4*time.Minute, 3*time.Minute+config.FailureConfirmation)
	lookback := start - lookbackSpan.Milliseconds()
	var sources []string
	var activeIDs []string
	for _, target := range healthTargets {
		activeIDs = append(activeIDs, "'"+target.ID+"'")
		sources = append(sources, "SELECT * FROM ("+HealthSamplesSQL(target, lookback, now.UnixMilli())+")")
	}
	activeFilter := " AND target_id NOT IN (" + strings.Join(activeIDs, ",") + ")"
	excluded := " AND target_id NOT IN ('nightly')"
	for _, src := range []struct {
		table, filter string
		gap           time.Duration
	}{{"target_status", excluded + activeFilter, 30 * time.Second}, {"task_status", activeFilter, 3 * time.Minute}} {
		obs := fmt.Sprintf("SELECT collector_id,target_id,ts,state FROM %s WHERE ts>=%d AND ts<=%d%s", src.table, lookback, now.UnixMilli(), src.filter)
		sources = append(sources, "SELECT * FROM ("+ConfirmedSamplesSQL(obs, src.gap.Milliseconds(), now.UnixMilli())+")")
	}
	type row struct {
		collector, target        string
		bucket, up, total, worst int64
	}
	var want []row
	refRows, err := s.db.QueryContext(ctx, `SELECT collector_id,target_id,ts/3600000*3600000,
       sum(CASE WHEN state='up' THEN 1 ELSE 0 END),
       sum(CASE WHEN state IN ('up','down') THEN 1 ELSE 0 END),
       min(CASE state WHEN 'down' THEN 0 WHEN 'up' THEN 2 ELSE 1 END)
FROM (`+strings.Join(sources, " UNION ALL ")+`) WHERE ts>=?
GROUP BY 1,2,3 ORDER BY 1,2,3`, start)
	if err != nil {
		t.Fatal(err)
	}
	for refRows.Next() {
		var r row
		if err := refRows.Scan(&r.collector, &r.target, &r.bucket, &r.up, &r.total, &r.worst); err != nil {
			t.Fatal(err)
		}
		want = append(want, r)
	}
	refRows.Close()

	// Run our new streaming rollupStatus and compare row-for-row!
	if err := s.rollupStatus(ctx, now.UnixMilli()); err != nil {
		t.Fatal(err)
	}
	gotRows, err := s.db.QueryContext(ctx, `SELECT collector_id,target_id,ts,up,total,worst FROM status_hour ORDER BY 1,2,3`)
	if err != nil {
		t.Fatal(err)
	}
	var got []row
	for gotRows.Next() {
		var r row
		if err := gotRows.Scan(&r.collector, &r.target, &r.bucket, &r.up, &r.total, &r.worst); err != nil {
			t.Fatal(err)
		}
		got = append(got, r)
	}
	gotRows.Close()

	if !reflect.DeepEqual(got, want) {
		t.Fatalf("streaming rollupStatus diverged from reference SQL:\ngot:  %+v\nwant: %+v", got, want)
	}

	// Verify SetHealthTargets does NOT zero lastRollup when inputs are unchanged (even reordered).
	s.rollupMu.Lock()
	savedRollup := s.lastRollup
	s.rollupMu.Unlock()
	if savedRollup == 0 {
		t.Fatal("expected lastRollup > 0 after rollupStatus")
	}
	s.SetHealthTargets([]config.Target{healthTargets[2], healthTargets[0], healthTargets[1]})
	s.rollupMu.Lock()
	afterSame := s.lastRollup
	s.rollupMu.Unlock()
	if afterSame != savedRollup {
		t.Fatalf("SetHealthTargets with identical targets zeroed lastRollup: got %d want %d", afterSame, savedRollup)
	}
	// Changing a target's probe interval (gap) MUST zero lastRollup.
	changed := append([]config.Target(nil), healthTargets...)
	changed[2].Probes = []config.Probe{{Type: "http", URL: "https://example.invalid", Interval: "2m", Timeout: "5s"}}
	s.SetHealthTargets(changed)
	s.rollupMu.Lock()
	afterChange := s.lastRollup
	s.rollupMu.Unlock()
	if afterChange != 0 {
		t.Fatalf("SetHealthTargets with changed gap did not reset lastRollup: got %d", afterChange)
	}
}

func TestIngressBatchGapFastPathAndInboxCache(t *testing.T) {
	ctx := context.Background()
	now := time.UnixMilli(2_000_000_000_000)
	s := openStore(t, Options{Now: func() time.Time { return now }, DisableMaintenance: true})

	// Empty inbox short-circuits without hitting SQLite.
	if s.hasInbox("c-fast") {
		t.Fatal("fresh store should not mark c-fast inbox non-empty")
	}
	empty, err := s.PendingIngressBatch(ctx, "c-fast")
	if err != nil || len(empty.Messages) != 0 || empty.Through != 0 {
		t.Fatalf("empty PendingIngressBatch: %+v err=%v", empty, err)
	}

	// Ingest a gap message (seq 4, fromSeq 1) + normal message (seq 5).
	gapMsg := pipeline.Message{
		CollectorID: "c-fast", Seq: 4, TS: now.UnixMilli(),
		Kind:    pipeline.KindDataGap,
		DataGap: &pipeline.DataGap{FromSeq: 1, ToSeq: 4, Dropped: 4, Reason: "gap"},
	}
	normMsg := ingressMessage(5)
	normMsg.CollectorID = "c-fast"
	normMsg.TS = now.UnixMilli() + 1000

	if _, err := s.IngestBatch(ctx, []pipeline.Message{gapMsg, normMsg}); err != nil {
		t.Fatal(err)
	}
	if !s.hasInbox("c-fast") {
		t.Fatal("expected inboxNonEmpty=true after IngestBatch")
	}

	// Verify gap_from stored accurately: 1 for gap row (seq 4), 0 for normal row (seq 5).
	var g4, g5 uint64
	if err := s.db.QueryRowContext(ctx, `SELECT gap_from FROM collector_inbox WHERE collector_id='c-fast' AND seq=4`).Scan(&g4); err != nil || g4 != 1 {
		t.Fatalf("seq 4 gap_from=%d err=%v, want 1", g4, err)
	}
	if err := s.db.QueryRowContext(ctx, `SELECT gap_from FROM collector_inbox WHERE collector_id='c-fast' AND seq=5`).Scan(&g5); err != nil || g5 != 0 {
		t.Fatalf("seq 5 gap_from=%d err=%v, want 0", g5, err)
	}

	// Corrupt payload on both rows: CompleteIngressBatch MUST still succeed because fast path
	// uses gap_from / seq directly and performs ZERO JSON unmarshaling!
	if _, err := s.db.ExecContext(ctx, `UPDATE collector_inbox SET payload='not-valid-json' WHERE collector_id='c-fast'`); err != nil {
		t.Fatal(err)
	}
	if err := s.CompleteIngressBatch(ctx, "c-fast", 5); err != nil {
		t.Fatalf("CompleteIngressBatch unmarshaled payload on fast path: %v", err)
	}
	if s.hasInbox("c-fast") {
		t.Fatal("expected inboxNonEmpty=false after completing full batch")
	}
	if ack, err := s.LastCommitted(ctx, "c-fast"); err != nil || ack != 5 {
		t.Fatalf("LastCommitted via maintenanceView: ack=%d err=%v", ack, err)
	}

	// Backward-compatible fallback test: simulate a pre-028 gap row with gap_from=0 and seq != applied+1.
	gapMsg2 := pipeline.Message{
		CollectorID: "c-fast", Seq: 9, TS: now.UnixMilli() + 2000,
		Kind:    pipeline.KindDataGap,
		DataGap: &pipeline.DataGap{FromSeq: 6, ToSeq: 9, Dropped: 4, Reason: "legacy-gap"},
	}
	if _, err := s.IngestBatch(ctx, []pipeline.Message{gapMsg2}); err != nil {
		t.Fatal(err)
	}
	if _, err := s.db.ExecContext(ctx, `UPDATE collector_inbox SET gap_from=0 WHERE collector_id='c-fast' AND seq=9`); err != nil {
		t.Fatal(err)
	}
	if err := s.CompleteIngressBatch(ctx, "c-fast", 9); err != nil {
		t.Fatalf("legacy pre-028 gap_from=0 fallback failed: %v", err)
	}

	// Verify read-your-own-writes across other read helpers routed to maintenanceView.db.
	alert := rules.Alert{
		ID: "a-ro-1", RuleID: "r1", CollectorID: "c-fast", TargetID: "web",
		State: rules.StateFiring, Severity: "critical", StartedAt: now.UnixMilli(),
		Summary: "ro-check", NotificationAt: now.UnixMilli(), NotificationKey: "firing:1",
	}
	if err := s.SaveTransition(ctx, alert, rules.Event{AlertID: alert.ID, TS: now.UnixMilli(), Kind: "firing", Message: "ro-check"}); err != nil {
		t.Fatal(err)
	}
	if err := s.RecordNotification(ctx, notify.Attempt{
		ID: "notif-ro-1", AlertID: alert.ID, State: "firing", NotifierID: "n1",
		TS: now.UnixMilli(), OK: true, MessageID: "msg-ro-1", EventKey: "firing:1",
	}); err != nil {
		t.Fatal(err)
	}
	if active, err := s.ActiveAlerts(ctx); err != nil || len(active) != 1 {
		t.Fatalf("ActiveAlerts via readDB: %+v err=%v", active, err)
	}
	if digest, err := s.DigestAlerts(ctx, alert, now.UnixMilli()+1000); err != nil || digest.Total != 1 {
		t.Fatalf("DigestAlerts via readDB: %+v err=%v", digest, err)
	}
	if ca, err := s.CardActionAlert(ctx, alert.ID); err != nil || ca.ID != alert.ID {
		t.Fatalf("CardActionAlert via readDB: %+v err=%v", ca, err)
	}
	if cn, err := s.CardNotification(ctx, "msg-ro-1", alert.ID, "firing:1"); err != nil || cn.ID != "notif-ro-1" {
		t.Fatalf("CardNotification via readDB: %+v err=%v", cn, err)
	}
	if _, _, err := s.ClaimOperation(ctx, OperationRequest{RequestID: "op-ro-1", CollectorID: "c-fast", GrantID: "g1", Version: "v1", Service: "svc"}, "hash-1"); err != nil {
		t.Fatal(err)
	}
	if op, err := s.OperationRequest(ctx, "op-ro-1", "hash-1"); err != nil || op.RequestID != "op-ro-1" {
		t.Fatalf("OperationRequest via readDB: %+v err=%v", op, err)
	}
	if _, err := s.OperationRequest(ctx, "op-ro-1", "wrong-hash"); !errors.Is(err, collector.ErrOperationConflict) {
		t.Fatalf("OperationRequest wrong hash: %v", err)
	}
}

func TestAllowReadersIdlePoolAndCacheSizes(t *testing.T) {
	ctx := context.Background()
	s := openStore(t, Options{DisableMaintenance: true})

	var writerCache, writerAutoVac int
	if err := s.db.QueryRowContext(ctx, `PRAGMA cache_size`).Scan(&writerCache); err != nil {
		t.Fatal(err)
	}
	if err := s.db.QueryRowContext(ctx, `PRAGMA auto_vacuum`).Scan(&writerAutoVac); err != nil {
		t.Fatal(err)
	}
	if writerCache != -8000 {
		t.Fatalf("writer cache_size=%d, want -8000", writerCache)
	}
	if writerAutoVac != 2 {
		t.Fatalf("brand-new store auto_vacuum=%d, want 2 (INCREMENTAL)", writerAutoVac)
	}

	view, err := OpenView(ctx, s.path)
	if err != nil {
		t.Fatal(err)
	}
	defer view.Close()
	var readerCache int
	if err := view.db.QueryRowContext(ctx, `PRAGMA cache_size`).Scan(&readerCache); err != nil {
		t.Fatal(err)
	}
	if readerCache != -4000 {
		t.Fatalf("reader cache_size=%d, want -4000", readerCache)
	}

	view.AllowReaders(ctx, 8)
	stats := view.db.Stats()
	if stats.MaxOpenConnections != 8 || stats.Idle != 4 {
		t.Fatalf("AllowReaders(8) stats=%+v, want MaxOpen=8 Idle=4", stats)
	}

	view2, err := OpenView(ctx, s.path)
	if err != nil {
		t.Fatal(err)
	}
	defer view2.Close()
	view2.AllowReaders(ctx, 2)
	if stats2 := view2.db.Stats(); stats2.MaxOpenConnections != 2 || stats2.Idle != 2 {
		t.Fatalf("AllowReaders(2) stats=%+v, want MaxOpen=2 Idle=2", stats2)
	}
}

func TestQuerySharePoolAuthorizerIsolationAndExactSizeCounter(t *testing.T) {
	ctx := context.Background()
	v := shareQueryFixture(t)

	// Add certificate rows to test v_probe_certificates through QueryShare as well.
	s, err := sql.Open("sqlite", v.path)
	if err != nil {
		t.Fatal(err)
	}
	for _, pair := range [][2]string{{"fake-a", "web"}, {"outside-host", "outside-target"}} {
		if _, err := s.ExecContext(ctx, `INSERT INTO probe_results(collector_id,target_id,probe,ts,ok,latency_ms,tls_not_after,tls_subject) VALUES(?,?,'0',2000000000000,1,10,2001000000000,?)`, pair[0], pair[1], pair[0]+":"+pair[1]); err != nil {
			s.Close()
			t.Fatal(err)
		}
	}
	s.Close()

	// Warm pool and force MaxOpenConns(1) so all sequential calls strictly reuse ONE physical SQLite connection.
	if _, err := v.QueryShare(ctx, `SELECT value FROM unregistered`, ShareScope{}, nil); err != nil {
		t.Fatalf("unrestricted initial query failed: %v", err)
	}
	v.shareMu.Lock()
	pool := v.shareDB
	v.shareMu.Unlock()
	if pool == nil {
		t.Fatal("expected pooled shareDB to be initialized")
	}
	pool.SetMaxOpenConns(1)
	pool.SetMaxIdleConns(1)

	scopeA := ShareScope{Collectors: []string{"fake-a"}, Targets: []string{"web"}}
	scopeB := ShareScope{Collectors: []string{"outside-host"}, Targets: []string{"outside-target"}}

	// After unrestricted access on this exact connection, scoped queries MUST fail closed on unregistered/system_metrics
	// and filter v_target_current + v_probe_certificates strictly.
	if _, err := v.QueryShare(ctx, `SELECT value FROM unregistered`, scopeA, nil); err == nil {
		t.Fatal("authorizer leaked unrestricted policy onto reused pooled connection")
	}
	if _, err := v.QueryShare(ctx, `SELECT * FROM system_metrics`, scopeA, nil); !errors.Is(err, ErrShareDimension) {
		t.Fatalf("expected ErrShareDimension on reused connection, got %v", err)
	}
	if _, err := v.QueryShare(ctx, `WITH __lgmon_v_target_current_cols AS (SELECT * FROM target_status) SELECT * FROM __lgmon_v_target_current_cols`, scopeA, nil); err == nil {
		t.Fatal("reserved __lgmon_ CTE prefix was accepted")
	}
	resA, err := v.QueryShare(ctx, `SELECT collector_id,target_id,tls_subject FROM v_probe_certificates`, scopeA, nil)
	if err != nil || len(resA.Rows) != 1 || resA.Rows[0][2] != "fake-a:web" {
		t.Fatalf("scopeA v_probe_certificates=%+v err=%v", resA, err)
	}
	resB, err := v.QueryShare(ctx, `SELECT collector_id,target_id,tls_subject FROM v_probe_certificates`, scopeB, nil)
	if err != nil || len(resB.Rows) != 1 || resB.Rows[0][2] != "outside-host:outside-target" {
		t.Fatalf("scopeB v_probe_certificates=%+v err=%v", resB, err)
	}

	// Restore concurrency to 4 and run concurrent mixed scopes.
	pool.SetMaxOpenConns(4)
	var wg sync.WaitGroup
	errs := make(chan error, 40)
	for i := 0; i < 40; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			if i%2 == 0 {
				res, err := v.QueryShare(ctx, `SELECT collector_id,target_id FROM v_target_current`, scopeA, nil)
				if err != nil || len(res.Rows) != 1 || res.Rows[0][0] != "fake-a" || res.Rows[0][1] != "web" {
					errs <- fmt.Errorf("goroutine %d scopeA leak: %+v err=%v", i, res, err)
				}
			} else {
				res, err := v.QueryShare(ctx, `SELECT collector_id,target_id FROM v_target_current`, scopeB, nil)
				if err != nil || len(res.Rows) != 1 || res.Rows[0][0] != "outside-host" || res.Rows[0][1] != "outside-target" {
					errs <- fmt.Errorf("goroutine %d scopeB leak: %+v err=%v", i, res, err)
				}
			}
		}(i)
	}
	wg.Wait()
	close(errs)
	for err := range errs {
		t.Fatal(err)
	}

	// Verify checkShareResultSize matches len(json.Marshal(res)) to the exact byte.
	cases := []rules.QueryResult{
		{Columns: []string{}, Rows: [][]any{}, Truncated: false},
		{Columns: nil, Rows: nil, Truncated: true},
		{Columns: []string{"a", "b<>&"}, Rows: [][]any{{"hello 世界", int64(42)}, {[]byte{0, 1, 255}, nil}}, Truncated: false},
		{Columns: []string{"x"}, Rows: [][]any{{3.14159}, {true}, {""}}, Truncated: true},
	}
	for idx, tc := range cases {
		raw, err := json.Marshal(tc)
		if err != nil {
			t.Fatal(err)
		}
		if err := checkShareResultSize(tc, len(raw)); err != nil {
			t.Fatalf("case %d: exact byte limit %d rejected: %v", idx, len(raw), err)
		}
		if err := checkShareResultSize(tc, len(raw)-1); !errors.Is(err, ErrShareResultSize) {
			t.Fatalf("case %d: limit %d should reject %d-byte payload, got %v", idx, len(raw)-1, len(raw), err)
		}
	}
}

func TestMaintenanceGuardsZeroWriteTxAndOptimizeAndIncrementalVacuum(t *testing.T) {
	ctx := context.Background()
	now := time.Date(2026, 12, 10, 12, 0, 0, 0, time.UTC)
	s := openStore(t, Options{Now: func() time.Time { return now }, DisableMaintenance: true, DisableArchive: true})

	// Seed rows that previously triggered permanently-true cleanup guards every minute:
	// 1. Single unchanged service_status older than 24h (latest row must stay!).
	// 2. Single unchanged inventory_snapshots older than 6h (latest row must stay!).
	// 3. Resolved alert started before hourCutoff (30d) but resolved AFTER hourCutoff.
	// 4. Active network_metrics row (not 0/0).
	old48h := now.Add(-48 * time.Hour).UnixMilli()
	old40d := now.Add(-40 * 24 * time.Hour).UnixMilli()
	recent1d := now.Add(-24 * time.Hour).UnixMilli()
	for _, stmt := range []struct {
		q    string
		args []any
	}{
		{`INSERT INTO service_status(collector_id,name,ts,state,start_type,pid,detail) VALUES('c1','WinRM',?,'running','auto',1,'{}')`, []any{old48h}},
		{`INSERT INTO inventory_snapshots(collector_id,kind,scope,seq,ts,entries) VALUES('c1','startup','run',1,?,'[]')`, []any{old48h}},
		{`INSERT INTO alerts(id,rule_id,collector_id,target_id,state,severity,started_at,resolved_at,summary) VALUES('a-long','r1','c1','web','resolved','warning',?,?,'long-lived')`, []any{old40d, recent1d}},
		{`INSERT INTO network_metrics(collector_id,name,ts,bytes_sent,bytes_received,send_bytes_per_sec,receive_bytes_per_sec) VALUES('c1','Eth0',?,100,200,10,20)`, []any{now.Add(-time.Hour).UnixMilli()}},
		{`INSERT INTO target_status(collector_id,target_id,ts,state,detail) VALUES('c1','web',?,'up','{}')`, []any{now.Add(-time.Hour).UnixMilli()}},
	} {
		if _, err := s.db.ExecContext(ctx, stmt.q, stmt.args...); err != nil {
			t.Fatal(err)
		}
	}

	// First Prune advances raw_watermarks and runs PRAGMA analysis_limit=400; PRAGMA optimize(0x10002).
	if err := s.Prune(ctx); err != nil {
		t.Fatal(err)
	}
	var statRows int
	if err := s.db.QueryRowContext(ctx, `SELECT count(*) FROM sqlite_stat1`).Scan(&statRows); err != nil || statRows == 0 {
		t.Fatalf("expected sqlite_stat1 populated after first maintenance optimize, count=%d err=%v", statRows, err)
	}
	// Verify none of the protected rows were deleted.
	if count(t, s, "service_status") != 1 || count(t, s, "alerts") != 1 {
		t.Fatalf("protected rows deleted: service_status=%d alerts=%d", count(t, s, "service_status"), count(t, s, "alerts"))
	}

	// Re-insert single old inventory snapshot (first Prune cleaned rawCutoff for inventory_snapshots)
	// with ts between rawCutoff (24h) and 6h ago so only trimOldInventorySnapshots checks it.
	old10h := now.Add(-10 * time.Hour).UnixMilli()
	if _, err := s.db.ExecContext(ctx, `INSERT INTO inventory_snapshots(collector_id,kind,scope,seq,ts,entries) VALUES('c1','startup','run',2,?,'[]')`, old10h); err != nil {
		t.Fatal(err)
	}

	// Record SQLite file change counter (bytes 24..27 of header via PRAGMA data_version on separate reader)
	// across a second cleanExpired + purgeLegacyIdleNetworkMetrics(force=true): ZERO writer commits should occur!
	probeView, err := OpenViewWithClock(ctx, s.path, func() time.Time { return now })
	if err != nil {
		t.Fatal(err)
	}
	defer probeView.Close()
	var verBefore int64
	if err := probeView.db.QueryRowContext(ctx, `PRAGMA data_version`).Scan(&verBefore); err != nil {
		t.Fatal(err)
	}
	if err := s.cleanExpired(ctx, now.UnixMilli()); err != nil {
		t.Fatal(err)
	}
	if err := s.purgeLegacyIdleNetworkMetrics(ctx, true); err != nil {
		t.Fatal(err)
	}
	var verAfter int64
	if err := probeView.db.QueryRowContext(ctx, `PRAGMA data_version`).Scan(&verAfter); err != nil {
		t.Fatal(err)
	}
	if verAfter != verBefore {
		t.Fatalf("no-op maintenance guards acquired unexpected writer transaction: data_version %d -> %d", verBefore, verAfter)
	}

	// Test legacy auto_vacuum=0 DB (with existing tables) converts once to INCREMENTAL (2) when bloated,
	// then reclaims incrementally on subsequent bloat.
	legacyPath := filepath.Join(t.TempDir(), "legacy.db")
	seedStore, err := Open(ctx, Options{Path: legacyPath, Now: func() time.Time { return now }, DisableMaintenance: true, DisableArchive: true})
	if err != nil {
		t.Fatal(err)
	}
	if err := seedStore.Close(); err != nil {
		t.Fatal(err)
	}
	legacyRaw, err := sql.Open("sqlite", legacyPath)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := legacyRaw.ExecContext(ctx, `PRAGMA auto_vacuum = NONE; VACUUM;`); err != nil {
		legacyRaw.Close()
		t.Fatal(err)
	}
	legacyRaw.Close()

	legacyStore := openStore(t, Options{Path: legacyPath, Now: func() time.Time { return now }, DisableMaintenance: true, DisableArchive: true})
	var av int
	if err := legacyStore.db.QueryRowContext(ctx, `PRAGMA auto_vacuum`).Scan(&av); err != nil || av != 0 {
		t.Fatalf("expected legacy DB to start with auto_vacuum=0, got %d err=%v", av, err)
	}
	// Unbloated autoVacuumIfBloated must NOT convert yet.
	legacyStore.autoVacuumIfBloated(ctx)
	if err := legacyStore.db.QueryRowContext(ctx, `PRAGMA auto_vacuum`).Scan(&av); err != nil || av != 0 {
		t.Fatalf("unbloated legacy DB converted prematurely: auto_vacuum=%d", av)
	}

	seedBloat := func(tag string, count int) {
		payload := strings.Repeat("b", 128*1024)
		tx, err := legacyStore.db.BeginTx(ctx, nil)
		if err != nil {
			t.Fatal(err)
		}
		for i := range count {
			if _, err := tx.ExecContext(ctx, `INSERT INTO inventory_snapshots(collector_id,kind,scope,seq,ts,entries) VALUES('c1','task',?,?,?,?)`,
				tag, 1000+i, now.Add(-time.Hour).UnixMilli()+int64(i), payload); err != nil {
				_ = tx.Rollback()
				t.Fatal(err)
			}
		}
		if err := tx.Commit(); err != nil {
			t.Fatal(err)
		}
		if _, err := legacyStore.db.ExecContext(ctx, `DELETE FROM inventory_snapshots WHERE scope=?`, tag); err != nil {
			t.Fatal(err)
		}
		if err := legacyStore.Checkpoint(ctx, "TRUNCATE"); err != nil {
			t.Fatal(err)
		}
	}
	seedBloat("bloat1", 90)
	legacyStore.autoVacuumIfBloated(ctx)
	if err := legacyStore.db.QueryRowContext(ctx, `PRAGMA auto_vacuum`).Scan(&av); err != nil || av != 2 {
		t.Fatalf("expected bloated legacy DB to convert to INCREMENTAL (2), got %d err=%v", av, err)
	}

	// Second bloat (~3500 pages > 2000): one autoVacuumIfBloated tick reclaims incrementally (~2000 pages) without full rewrite.
	seedBloat("bloat2", 110)
	var freeBefore int64
	if err := legacyStore.db.QueryRowContext(ctx, `PRAGMA freelist_count`).Scan(&freeBefore); err != nil || freeBefore < 2500 {
		t.Fatalf("expected >=2500 freelist pages before incremental vacuum, got %d err=%v", freeBefore, err)
	}
	legacyStore.autoVacuumIfBloated(ctx)
	var freeAfter int64
	if err := legacyStore.db.QueryRowContext(ctx, `PRAGMA freelist_count`).Scan(&freeAfter); err != nil {
		t.Fatal(err)
	}
	if freeAfter >= freeBefore-1000 {
		t.Fatalf("incremental_vacuum(2000) did not reclaim bounded pages: before=%d after=%d", freeBefore, freeAfter)
	}
}

func TestColumnarAggregationMatchesLegacyJSONEach(t *testing.T) {
	ctx := context.Background()
	now := time.Date(2026, 12, 10, 12, 0, 0, 0, time.UTC)
	s := openStore(t, Options{Now: func() time.Time { return now }, DisableMaintenance: true})
	bucketTS := floorBucket(now.Add(-5*time.Minute).UnixMilli(), minuteMS)

	// Seed system_metrics (row 1 has swap+load1, row 2 has swapTotal=0 and no load1),
	// disk_metrics, network_metrics (active + idle 0/0), process_samples (2 PIDs at same ts), script_metrics.
	for _, q := range []struct {
		sql  string
		args []any
	}{
		{`INSERT INTO system_metrics(collector_id,ts,cpu,memory_total,memory_used,memory_available,memory_percent,uptime,detail) VALUES('c1',?,20,1000,400,600,40,100,'{"swapTotal":500,"swapPercent":25,"load1":1.5}')`, []any{bucketTS + 1000}},
		{`INSERT INTO system_metrics(collector_id,ts,cpu,memory_total,memory_used,memory_available,memory_percent,uptime,detail) VALUES('c1',?,60,1000,600,400,60,130,'{"swapTotal":0,"swapPercent":0}')`, []any{bucketTS + 2000}},
		{`INSERT INTO disk_metrics(collector_id,path,ts,total,used,free,used_percent) VALUES('c1','C:\',?,100,40,60,40),('c1','C:\',?,100,50,50,50),('c1','D:\',?,200,20,180,10)`, []any{bucketTS + 1000, bucketTS + 2000, bucketTS + 1000}},
		{`INSERT INTO network_metrics(collector_id,name,ts,bytes_sent,bytes_received,send_bytes_per_sec,receive_bytes_per_sec) VALUES('c1','Eth0',?,100,200,10,20),('c1','Eth0',?,300,600,30,40),('c1','Idle0',?,0,0,0,0)`, []any{bucketTS + 1000, bucketTS + 2000, bucketTS + 1000}},
		{`INSERT INTO process_samples(collector_id,target_id,ts,pid,cpu,rss,created_at,interval_ms) VALUES('c1','web',?,10,12,100,1,2000),('c1','web',?,11,8,200,1,2000),('c1','web',?,10,40,500,1,2000)`, []any{bucketTS + 1000, bucketTS + 1000, bucketTS + 2000}},
		{`INSERT INTO script_metrics(collector_id,target_id,probe,ts,name,value) VALUES('c1','web','0',?,'age',5),('c1','web','0',?,'age',15)`, []any{bucketTS + 1000, bucketTS + 2000}},
	} {
		if _, err := s.db.ExecContext(ctx, q.sql, q.args...); err != nil {
			t.Fatal(err)
		}
	}

	legacySources := map[string]string{
		"system_metrics": `SELECT s.collector_id,'',j.key,'','',j.value FROM system_metrics s,
json_each(json_object('system.cpu_percent',cpu,'system.memory_total_bytes',memory_total,'system.memory_used_bytes',memory_used,
'system.memory_available_bytes',memory_available,'system.memory_percent',memory_percent,'system.uptime_seconds',uptime,
'system.swap_percent',CASE WHEN json_extract(detail,'$.swapTotal')>0 THEN json_extract(detail,'$.swapPercent') END,
'system.load1',json_extract(detail,'$.load1'))) j WHERE j.value IS NOT NULL AND ts>=? AND ts<?`,
		"disk_metrics": `SELECT d.collector_id,'',j.key,d.path,'',j.value FROM disk_metrics d,
json_each(json_object('disk.total_bytes',total,'disk.used_bytes',used,'disk.free_bytes',free,'disk.used_percent',used_percent)) j WHERE ts>=? AND ts<?`,
		"network_metrics": `SELECT n.collector_id,'',j.key,n.name,'',j.value FROM network_metrics n,
json_each(json_object('network.bytes_sent',bytes_sent,'network.bytes_received',bytes_received,'network.send_bytes_per_sec',send_bytes_per_sec,'network.receive_bytes_per_sec',receive_bytes_per_sec)) j WHERE ts>=? AND ts<? AND (bytes_sent>0 OR bytes_received>0 OR send_bytes_per_sec>0 OR receive_bytes_per_sec>0)`,
		"script_metrics": `SELECT collector_id,target_id,'script.'||name,'',probe,value FROM script_metrics WHERE ts>=? AND ts<?`,
		"process_samples": `SELECT p.collector_id,p.target_id,j.key,'','',j.value FROM
(SELECT collector_id,target_id,ts,total(cpu) AS cpu,total(rss) AS rss FROM process_samples WHERE ts>=? AND ts<? GROUP BY collector_id,target_id,ts) p,
json_each(json_object('process.cpu_percent',cpu,'process.rss_bytes',rss)) j`,
	}

	type mKey struct {
		collector, target, name, resource, probe string
	}
	type mVal struct {
		samples      int64
		sum, maximum float64
	}
	tx, err := s.maintenanceView.db.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback()

	for source, legacySQL := range legacySources {
		gotBucket := aggregateBucket{level: "minute", source: source, ts: bucketTS}
		if err := readMinute(ctx, tx, &gotBucket); err != nil {
			t.Fatalf("columnar readMinute(%s): %v", source, err)
		}
		wantBucket := aggregateBucket{level: "minute", source: source, ts: bucketTS}
		if err := readMetricRows(ctx, tx, &wantBucket, `WITH values_by_metric(collector_id,target_id,name,resource,probe,value) AS (`+legacySQL+`)
SELECT collector_id,target_id,name,resource,probe,count(*),total(value),max(value)
FROM values_by_metric GROUP BY collector_id,target_id,name,resource,probe`, bucketTS, bucketTS+minuteMS); err != nil {
			t.Fatalf("legacy readMinute(%s): %v", source, err)
		}
		toMap := func(items []aggregateMetric) map[mKey]mVal {
			m := make(map[mKey]mVal, len(items))
			for _, it := range items {
				m[mKey{it.collector, it.target, it.name, it.resource, it.probe}] = mVal{it.samples, it.sum, it.maximum}
			}
			return m
		}
		gotMap, wantMap := toMap(gotBucket.metrics), toMap(wantBucket.metrics)
		if !reflect.DeepEqual(gotMap, wantMap) {
			t.Fatalf("source %s parity mismatch:\ngot:  %+v\nwant: %+v", source, gotMap, wantMap)
		}
	}
}

func TestLoadReplayParityBatchScriptsAndLegacyProcessMergeJoin(t *testing.T) {
	ctx := context.Background()
	s := openStore(t, Options{DisableMaintenance: true})

	// Seed 2 collectors across baseline (< since=5000) and range [5000, 10000] plus out-of-range (> 10000).
	for _, cid := range []string{"c1", "c2"} {
		if err := s.RegisterCollector(ctx, CollectorRecord{ID: cid, Hostname: cid + "-host", FirstSeen: 1000, LastSeen: 10000}); err != nil {
			t.Fatal(err)
		}
		for _, ts := range []int64{1000, 3000, 6000, 9000, 12000} {
			if err := s.Write(ctx, pipeline.Message{
				CollectorID: cid, Seq: 1, TS: ts, Kind: pipeline.KindSystemMetrics,
				SystemMetrics: &collector.SystemMetrics{TS: ts, CPUPercent: float64(ts / 1000)},
			}); err != nil {
				t.Fatal(err)
			}
			if err := s.Write(ctx, pipeline.Message{
				CollectorID: cid, Seq: 1, TS: ts, Kind: pipeline.KindTargetStatus,
				TargetStatus: &pipeline.TargetStatus{
					TargetID:  "web",
					State:     "up",
					Processes: []pipeline.ProcessRef{{PID: 77, CreatedAt: 500, Name: "web.exe"}},
				},
			}); err != nil {
				t.Fatal(err)
			}
			if err := s.Write(ctx, pipeline.Message{
				CollectorID: cid, Seq: 1, TS: ts, Kind: pipeline.KindProbeResult,
				ProbeResult: &pipeline.ProbeResult{
					TargetID: "web", Probe: 0, Type: "script", OK: true,
					Metrics: map[string]float64{"age": float64(ts / 1000), "lag": 2.5},
				},
			}); err != nil {
				t.Fatal(err)
			}
		}
	}
	if err := s.Flush(ctx); err != nil {
		t.Fatal(err)
	}
	// Seed legacy process_samples with created_at=0 (resolvable via merge-join + 1 unresolvable PID 999).
	for _, stmt := range []struct {
		cid string
		ts  int64
		pid int
	}{
		{"c1", 2000, 77},  // baseline (< 5000)
		{"c1", 6500, 77},  // in-range, resolves via loaded target_status at 6000
		{"c1", 9500, 999}, // unresolvable PID -> skipped with warning
		{"c2", 7000, 77},  // in-range on c2
	} {
		if _, err := s.db.ExecContext(ctx, `INSERT INTO process_samples(collector_id,target_id,ts,pid,cpu,rss,created_at,interval_ms) VALUES(?,'web',?,?,15,2048,0,2000)`, stmt.cid, stmt.ts, stmt.pid); err != nil {
			t.Fatal(err)
		}
	}

	view, err := OpenView(ctx, s.path)
	if err != nil {
		t.Fatal(err)
	}
	defer view.Close()

	// 1. System metrics replay: 2 collectors * (1 baseline at 3000 + 2 in-range at 6000, 9000) = 6.
	sysData, err := view.LoadReplay(ctx, config.Rule{Type: "metric_threshold", Metric: "system.cpu_percent"}, 5000, 10000)
	if err != nil || len(sysData.Messages) != 6 {
		t.Fatalf("system replay: len=%d err=%v", len(sysData.Messages), err)
	}
	if sysData.Messages[0].TS != 3000 || sysData.Messages[5].TS != 9000 {
		t.Fatalf("system replay ordering wrong: first=%d last=%d", sysData.Messages[0].TS, sysData.Messages[5].TS)
	}

	// 2. Script probe replay: 6 target_status + 6 probe_results, all with batch-restored metrics.
	scriptData, err := view.LoadReplay(ctx, config.Rule{Type: "metric_threshold", Target: "web", Metric: "script.age"}, 5000, 10000)
	if err != nil || len(scriptData.Messages) != 12 {
		t.Fatalf("script replay: len=%d err=%v", len(scriptData.Messages), err)
	}
	probeCount := 0
	for _, m := range scriptData.Messages {
		if m.Kind == pipeline.KindProbeResult {
			probeCount++
			if m.ProbeResult.Metrics["age"] != float64(m.TS/1000) || m.ProbeResult.Metrics["lag"] != 2.5 {
				t.Fatalf("batch script_metrics wrong at ts=%d: %+v", m.TS, m.ProbeResult.Metrics)
			}
		}
	}
	if probeCount != 6 {
		t.Fatalf("expected 6 script probes, got %d", probeCount)
	}

	// 3. Process replay with legacy created_at=0 merge-join + 1 skipped unresolvable row.
	procData, err := view.LoadReplay(ctx, config.Rule{Type: "metric_threshold", Target: "web", Metric: "process.cpu_percent"}, 5000, 10000)
	if err != nil {
		t.Fatal(err)
	}
	if len(procData.Warnings) != 1 || !strings.Contains(procData.Warnings[0], "1 条") {
		t.Fatalf("expected 1 skipped legacy process warning, got %+v", procData.Warnings)
	}
	resolved := 0
	for _, m := range procData.Messages {
		if m.Kind == pipeline.KindProcessSample {
			resolved++
			if m.ProcessSample.CreatedAt != 500 {
				t.Fatalf("legacy process CreatedAt=%d, want 500", m.ProcessSample.CreatedAt)
			}
		}
	}
	if resolved != 3 {
		t.Fatalf("expected 3 resolved legacy process samples, got %d", resolved)
	}
}

func TestExtractArchiveHeapPaginationEarlyExitAndSafeRowIDDeletion(t *testing.T) {
	ctx := context.Background()
	archiveDir := t.TempDir()
	now := time.Date(2026, 12, 10, 0, 0, 0, 0, time.UTC)

	// Write 6 chronological chunks across 6 separate days, 20 records per day = 120 records.
	var allTS []int64
	for day := 0; day < 6; day++ {
		dayBase := now.Add(-time.Duration(10-day) * 24 * time.Hour)
		recs := make([]ArchiveRecord, 0, 20)
		for i := 0; i < 20; i++ {
			ts := dayBase.Add(time.Duration(i) * time.Minute).UnixMilli()
			allTS = append(allTS, ts)
			recs = append(recs, ArchiveRecord{
				Table:       "target_status",
				TS:          ts,
				CollectorID: "c1",
				TargetID:    "web",
				Row:         map[string]any{"collector_id": "c1", "target_id": "web", "ts": ts, "state": "up", "detail": "{}"},
			})
		}
		if _, err := writeVerifiedArchiveChunks(ctx, archiveDir, "raw", recs, now.UnixMilli()); err != nil {
			t.Fatal(err)
		}
	}

	// 1. Page 1 (limit=10, offset=0) should exit early after scanning ONLY chunk 1!
	p1, err := extractArchiveFromDir(ctx, archiveDir, ArchiveExtractQuery{Limit: 10, Offset: 0})
	if err != nil {
		t.Fatal(err)
	}
	if p1.Returned != 10 || !p1.Truncated || p1.ChunksScanned != 1 {
		t.Fatalf("page1 expected Returned=10 Truncated=true ChunksScanned=1, got %+v", p1)
	}
	for i := range 10 {
		if p1.Records[i].TS != allTS[i] {
			t.Fatalf("page1[%d] ts=%d want=%d", i, p1.Records[i].TS, allTS[i])
		}
	}

	// 2. Exact chunk boundary (limit=20, offset=0): verifies Truncated=true accurately without reading chunks 3..6!
	pBoundary, err := extractArchiveFromDir(ctx, archiveDir, ArchiveExtractQuery{Limit: 20, Offset: 0})
	if err != nil {
		t.Fatal(err)
	}
	if pBoundary.Returned != 20 || !pBoundary.Truncated || pBoundary.ChunksScanned != 2 {
		t.Fatalf("boundary page expected Returned=20 Truncated=true ChunksScanned=2, got %+v", pBoundary)
	}

	// 3. Cross-chunk offset (offset=15, limit=10 -> records 15..24) scans only 2 chunks!
	pCross, err := extractArchiveFromDir(ctx, archiveDir, ArchiveExtractQuery{Limit: 10, Offset: 15})
	if err != nil {
		t.Fatal(err)
	}
	if pCross.Returned != 10 || !pCross.Truncated || pCross.ChunksScanned != 2 {
		t.Fatalf("cross-chunk page expected Returned=10 Truncated=true ChunksScanned=2, got %+v", pCross)
	}
	for i := range 10 {
		if pCross.Records[i].TS != allTS[15+i] {
			t.Fatalf("cross[%d] ts=%d want=%d", i, pCross.Records[i].TS, allTS[15+i])
		}
	}

	// 4. Full extraction returns all 120 records, Truncated=false, ChunksScanned=6.
	pAll, err := extractArchiveFromDir(ctx, archiveDir, ArchiveExtractQuery{Limit: 200, Offset: 0})
	if err != nil || pAll.Total != 120 || pAll.Returned != 120 || pAll.Truncated || pAll.ChunksScanned != 6 {
		t.Fatalf("full extraction mismatch: %+v err=%v", pAll, err)
	}

	// 5. Verify ts-ordered archival + exact rowid deletion NEVER deletes an unarchived lower-rowid row
	// when a late backfill row has a HIGHER rowid and an OLDER ts!
	dbNow := time.Date(2026, 12, 10, 12, 0, 0, 0, time.UTC)
	s := openStore(t, Options{Now: func() time.Time { return dbNow }, DisableMaintenance: true})
	cutoff := floorBucket(dbNow.Add(-24*time.Hour).UnixMilli(), hourMS)
	// Insert newer-ts row FIRST (lower rowid=1), then older-ts backfill row SECOND (higher rowid=2).
	if _, err := s.db.ExecContext(ctx, `INSERT INTO target_status(collector_id,target_id,ts,state,detail) VALUES('c1','web',?,'up','{"id":1}')`, cutoff-1000); err != nil {
		t.Fatal(err)
	}
	if _, err := s.db.ExecContext(ctx, `INSERT INTO target_status(collector_id,target_id,ts,state,detail) VALUES('c1','web',?,'up','{"id":2}')`, cutoff-5000); err != nil {
		t.Fatal(err)
	}
	// Archive batch of limit=1: ORDER BY ts ASC picks rowid=2 (older ts), must ONLY delete rowid=2!
	_, ids, archived, err := s.archiveExpiredBatchWithIDs(ctx, "raw", "target_status", "ts<?", []any{cutoff}, dbNow.UnixMilli(), 1)
	if err != nil || archived != 1 || len(ids) != 1 {
		t.Fatalf("archiveExpiredBatchWithIDs: archived=%d ids=%v err=%v", archived, ids, err)
	}
	if err := s.deleteArchivedRowIDs(ctx, "target_status", ids); err != nil {
		t.Fatal(err)
	}
	// Row 1 (ts=cutoff-1000) MUST still be present in target_status!
	var remainDetail string
	if err := s.db.QueryRowContext(ctx, `SELECT detail FROM target_status`).Scan(&remainDetail); err != nil || remainDetail != `{"id":1}` {
		t.Fatalf("unarchived lower-rowid row was wrongly deleted: remain=%q err=%v", remainDetail, err)
	}
}

func TestDBStorageStatsSamplingAndTTLCache(t *testing.T) {
	ctx := context.Background()
	now := time.Date(2026, 12, 10, 12, 0, 0, 0, time.UTC)
	s := openStore(t, Options{Now: func() time.Time { return now }, DisableMaintenance: true})

	// Seed 300 target_status rows (> 200 sample threshold) each with 100-byte detail -> expected ~42000 bytes.
	detail := strings.Repeat("a", 100)
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 300; i++ {
		if _, err := tx.ExecContext(ctx, `INSERT INTO target_status(collector_id,target_id,ts,state,detail) VALUES('c1','web',?,'up',?)`, now.UnixMilli()-int64(i*1000), detail); err != nil {
			t.Fatal(err)
		}
	}
	if err := tx.Commit(); err != nil {
		t.Fatal(err)
	}

	curNow := now
	view, err := OpenViewWithClock(ctx, s.path, func() time.Time { return curNow })
	if err != nil {
		t.Fatal(err)
	}
	defer view.Close()

	st1, err := view.DBStorageStats(ctx)
	if err != nil || len(st1.Tables) != 1 || st1.Tables[0].Name != "target_status" || st1.Tables[0].Rows != 300 {
		t.Fatalf("DBStorageStats unexpected: %+v err=%v", st1, err)
	}
	wantPayload := int64(300 * (40 + 100))
	if math.Abs(float64(st1.Tables[0].PayloadBytes-wantPayload)) > 1 {
		t.Fatalf("sampled payload=%d want=%d", st1.Tables[0].PayloadBytes, wantPayload)
	}

	// Insert 50 more rows; within 30s TTL cached value (300 rows) is returned.
	if _, err := s.db.ExecContext(ctx, `INSERT INTO target_status(collector_id,target_id,ts,state,detail) VALUES('c1','web',?,'up',?)`, now.UnixMilli()+1000, detail); err != nil {
		t.Fatal(err)
	}
	st2, err := view.DBStorageStats(ctx)
	if err != nil || st2.Tables[0].Rows != 300 {
		t.Fatalf("expected TTL cache hit with 300 rows, got %+v err=%v", st2, err)
	}

	// Explicit invalidation refreshes immediately.
	view.InvalidateStorageCache()
	st3, err := view.DBStorageStats(ctx)
	if err != nil || st3.Tables[0].Rows != 301 {
		t.Fatalf("expected refreshed stats with 301 rows after invalidation, got %+v err=%v", st3, err)
	}

	// Advancing clock past 30s expires TTL automatically.
	if _, err := s.db.ExecContext(ctx, `INSERT INTO target_status(collector_id,target_id,ts,state,detail) VALUES('c1','web',?,'up',?)`, now.UnixMilli()+2000, detail); err != nil {
		t.Fatal(err)
	}
	curNow = curNow.Add(31 * time.Second)
	st4, err := view.DBStorageStats(ctx)
	if err != nil || st4.Tables[0].Rows != 302 {
		t.Fatalf("expected refreshed stats after 30s TTL expiry, got %+v err=%v", st4, err)
	}
}

func TestViewAlertHistoryForTargetsAndTargetSampleReasons(t *testing.T) {
	ctx := context.Background()
	now := time.UnixMilli(2_000_000_000_000)
	s := openStore(t, Options{Now: func() time.Time { return now }, DisableMaintenance: true})

	for _, a := range []rules.Alert{
		{ID: "a1", RuleID: "r1", CollectorID: "c1", TargetID: "t1", State: rules.StateFiring, Severity: "critical", StartedAt: now.UnixMilli() - 5000, Summary: "t1-fire"},
		{ID: "a2", RuleID: "r2", CollectorID: "c1", TargetID: "t2", State: rules.StateResolved, Severity: "warning", StartedAt: now.UnixMilli() - 3000, ResolvedAt: now.UnixMilli() - 1000, Summary: "t2-res"},
		{ID: "a3", RuleID: "r3", CollectorID: "c1", TargetID: "t3", State: rules.StateFiring, Severity: "critical", StartedAt: now.UnixMilli() - 2000, Summary: "t3-other"},
		{ID: "a4", RuleID: "r1", CollectorID: "c1", TargetID: "t1", State: rules.StateResolved, Severity: "warning", StartedAt: now.UnixMilli() - 100000, ResolvedAt: now.UnixMilli() - 90000, Summary: "t1-old"},
	} {
		if err := s.SaveTransition(ctx, a, rules.Event{AlertID: a.ID, TS: a.StartedAt, Kind: a.State, Message: a.Summary}); err != nil {
			t.Fatal(err)
		}
	}

	view, err := OpenViewWithClock(ctx, s.path, func() time.Time { return now })
	if err != nil {
		t.Fatal(err)
	}
	defer view.Close()

	// Empty targetIDs returns empty slice without error.
	if empty, err := view.AlertHistoryForTargets(ctx, nil, "all", 0); err != nil || len(empty) != 0 {
		t.Fatalf("empty targetIDs: %+v err=%v", empty, err)
	}
	// Multi-target with deduplication + since filter.
	got, err := view.AlertHistoryForTargets(ctx, []string{"t2", "t1", "t1"}, "all", now.UnixMilli()-10000)
	if err != nil || len(got) != 2 || got[0].ID != "a2" || got[1].ID != "a1" {
		t.Fatalf("AlertHistoryForTargets(all): %+v err=%v", got, err)
	}
	firing, err := view.AlertHistoryForTargets(ctx, []string{"t1", "t2"}, rules.StateFiring, 0)
	if err != nil || len(firing) != 1 || firing[0].ID != "a1" {
		t.Fatalf("AlertHistoryForTargets(firing): %+v err=%v", firing, err)
	}

	// Test TargetSampleReasons across all 3 sources, duplicates, missing keys, and >250 chunking.
	if res, err := view.TargetSampleReasons(ctx, "target_status", nil, nil, nil); err != nil || res != nil {
		t.Fatalf("empty TargetSampleReasons: %+v err=%v", res, err)
	}
	if _, err := view.TargetSampleReasons(ctx, "invalid_table", []string{"c1"}, []string{"t1"}, []int64{1}); err == nil {
		t.Fatal("expected error for invalid source")
	}
	if _, err := view.TargetSampleReasons(ctx, "target_status", []string{"c1"}, []string{"t1", "t2"}, []int64{1}); err == nil {
		t.Fatal("expected error for mismatched slice lengths")
	}

	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 270; i++ {
		ts := now.UnixMilli() - int64(i*1000)
		if _, err := tx.ExecContext(ctx, `INSERT INTO target_status(collector_id,target_id,ts,state,detail) VALUES('c1','t1',?,'down',json_object('reason',?))`, ts, fmt.Sprintf("ts-reason-%d", i)); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := tx.ExecContext(ctx, `INSERT INTO task_status(collector_id,target_id,ts,state,detail) VALUES('c1','tk1',1000,'down','{"reason":"task-disabled"}')`); err != nil {
		t.Fatal(err)
	}
	if _, err := tx.ExecContext(ctx, `INSERT INTO probe_results(collector_id,target_id,probe,ts,ok,latency_ms,error) VALUES('c1','p1','0',2000,0,50,''),('c1','p1','1',2000,0,50,'dial timeout')`); err != nil {
		t.Fatal(err)
	}
	if err := tx.Commit(); err != nil {
		t.Fatal(err)
	}

	cids := make([]string, 0, 272)
	tids := make([]string, 0, 272)
	tss := make([]int64, 0, 272)
	for i := 0; i < 270; i++ {
		cids = append(cids, "c1")
		tids = append(tids, "t1")
		tss = append(tss, now.UnixMilli()-int64(i*1000))
	}
	// Append duplicate key and missing key.
	cids = append(cids, "c1", "c1")
	tids = append(tids, "t1", "t1")
	tss = append(tss, now.UnixMilli(), now.UnixMilli()+999999)

	reasons, err := view.TargetSampleReasons(ctx, "target_status", cids, tids, tss)
	if err != nil || len(reasons) != 272 {
		t.Fatalf("TargetSampleReasons len=%d err=%v", len(reasons), err)
	}
	if reasons[0] != "ts-reason-0" || reasons[269] != "ts-reason-269" || reasons[270] != "ts-reason-0" || reasons[271] != "" {
		t.Fatalf("TargetSampleReasons target_status mismatch: [0]=%q [269]=%q [270]=%q [271]=%q", reasons[0], reasons[269], reasons[270], reasons[271])
	}

	taskReasons, err := view.TargetSampleReasons(ctx, "task_status", []string{"c1", "c1"}, []string{"tk1", "tk1"}, []int64{1000, 9999})
	if err != nil || len(taskReasons) != 2 || taskReasons[0] != "task-disabled" || taskReasons[1] != "" {
		t.Fatalf("TargetSampleReasons task_status mismatch: %+v err=%v", taskReasons, err)
	}

	probeReasons, err := view.TargetSampleReasons(ctx, "probe_results", []string{"c1", "c1"}, []string{"p1", "p1"}, []int64{2000, 9999})
	if err != nil || len(probeReasons) != 2 || probeReasons[0] != "dial timeout" || probeReasons[1] != "" {
		t.Fatalf("TargetSampleReasons probe_results mismatch: %+v err=%v", probeReasons, err)
	}
}

func TestInventoryHashCacheAndRawMetricCollectorPushdown(t *testing.T) {
	ctx := context.Background()
	now := time.UnixMilli(2_000_000_000_000)
	s := openStore(t, Options{Now: func() time.Time { return now }, DisableMaintenance: true})

	a := startupEntry("a", "a")
	writeInventory(t, s, startupInventoryMessage(1, now.UnixMilli(), a))
	key := inventoryCacheKey{collector: "fake-inventory", kind: "startup", scope: "machine/64/Run"}
	entry, ok := s.lookupInventoryCache(key)
	if !ok || !entry.hasSnap || entry.ts != now.UnixMilli() {
		t.Fatalf("inventory hash cache not populated: ok=%v entry=%+v", ok, entry)
	}
	// Identical snapshot within 6h hits cache and skips snapshot write.
	writeInventory(t, s, startupInventoryMessage(2, now.Add(time.Minute).UnixMilli(), a))
	if count(t, s, "inventory_snapshots") != 1 {
		t.Fatalf("expected 1 deduplicated snapshot, got %d", count(t, s, "inventory_snapshots"))
	}
	// Identical snapshot after >6h writes a periodic snapshot and updates cached ts.
	after7h := now.Add(7 * time.Hour).UnixMilli()
	writeInventory(t, s, startupInventoryMessage(3, after7h, a))
	if count(t, s, "inventory_snapshots") != 2 {
		t.Fatalf("expected 2 snapshots after 7h, got %d", count(t, s, "inventory_snapshots"))
	}
	if entry2, ok := s.lookupInventoryCache(key); !ok || entry2.ts != after7h {
		t.Fatalf("inventory cache ts not updated: ok=%v entry=%+v", ok, entry2)
	}
	// Retention deleting from inventory_snapshots invalidates the cache.
	if err := s.cleanRawTable(ctx, "inventory_snapshots", after7h+1); err != nil {
		t.Fatal(err)
	}
	if _, ok := s.lookupInventoryCache(key); ok {
		t.Fatal("inventory cache was not invalidated after cleanRawTable deleted rows")
	}

	// Verify buildRawMetricPointsQuery pushes collector_id into all 5 UNION ALL branches.
	rawQ, rawArgs := buildRawMetricPointsQuery("c1", 0, now.UnixMilli())
	if got := strings.Count(rawQ, "collector_id=?"); got != 5 || len(rawArgs) != 15 {
		t.Fatalf("expected collector_id=? pushed into all 5 branches, got count=%d args=%d", got, len(rawArgs))
	}
	if plan := explainPlan(t, s.maintenanceView.db, rawQ, rawArgs...); strings.Contains(plan, "SCAN system_metrics") || strings.Contains(plan, "SCAN disk_metrics") || strings.Contains(plan, "SCAN network_metrics") || strings.Contains(plan, "SCAN script_metrics") || strings.Contains(plan, "SCAN process_samples") {
		t.Fatalf("collector-scoped rawMetricPoints still performed a table scan:\n%s", plan)
	}
}

func TestIngressInboxNonEmptyConcurrentOrdering(t *testing.T) {
	ctx := context.Background()
	base := time.UnixMilli(2_000_000_000_000)
	s := openStore(t, Options{Now: func() time.Time { return base }, DisableMaintenance: true})

	// 1. Deterministic back-to-back ordering test: queue CompleteIngressBatch(seq 1) and
	// IngestBatch(seq 2) concurrently while a barrier holds writeLoop so both operations are
	// queued and committed back-to-back in writeLoop. Because postCommit runs inside writeLoop,
	// CompleteIngressBatch(1)'s setInboxNonEmpty(false) can never run after IngestBatch(2)'s
	// setInboxNonEmpty(true).
	const cid = "c-race"
	msg := func(id string, seq uint64, ts int64) pipeline.Message {
		return pipeline.Message{
			CollectorID:  id,
			Seq:          seq,
			TS:           ts,
			Kind:         pipeline.KindTargetStatus,
			TargetStatus: &pipeline.TargetStatus{TargetID: "app", State: "up"},
		}
	}
	if _, err := s.IngestBatch(ctx, []pipeline.Message{msg(cid, 1, base.UnixMilli())}); err != nil {
		t.Fatal(err)
	}
	if !s.hasInbox(cid) {
		t.Fatal("expected inboxNonEmpty=true after initial IngestBatch")
	}

	enteredBarrier := make(chan struct{})
	releaseBarrier := make(chan struct{})
	barrierDone := make(chan error, 1)
	go func() {
		barrierDone <- s.operation(ctx, func(context.Context, *sql.Tx) error {
			close(enteredBarrier)
			<-releaseBarrier
			return nil
		})
	}()
	<-enteredBarrier

	completeDone := make(chan error, 1)
	ingestDone := make(chan error, 1)
	go func() {
		completeDone <- s.CompleteIngressBatch(ctx, cid, 1)
	}()
	// Wait until CompleteIngressBatch is enqueued ahead of IngestBatch in s.requests.
	for len(s.requests) < 1 {
		time.Sleep(time.Millisecond)
	}
	go func() {
		_, err := s.IngestBatch(ctx, []pipeline.Message{msg(cid, 2, base.UnixMilli()+1000)})
		ingestDone <- err
	}()
	for len(s.requests) < 2 {
		time.Sleep(time.Millisecond)
	}
	close(releaseBarrier)

	if err := <-barrierDone; err != nil {
		t.Fatalf("barrier op failed: %v", err)
	}
	if err := <-completeDone; err != nil {
		t.Fatalf("CompleteIngressBatch(1) failed: %v", err)
	}
	if err := <-ingestDone; err != nil {
		t.Fatalf("IngestBatch(2) failed: %v", err)
	}
	if !s.hasInbox(cid) {
		t.Fatal("inboxNonEmpty lost true state after back-to-back CompleteIngressBatch(1) -> IngestBatch(2)")
	}
	pending, err := s.PendingIngressBatch(ctx, cid)
	if err != nil {
		t.Fatalf("PendingIngressBatch failed: %v", err)
	}
	if pending.Through != 2 || len(pending.Messages) != 1 || pending.Messages[0].Seq != 2 {
		t.Fatalf("expected pending seq 2, got %+v", pending)
	}
	if err := s.CompleteIngressBatch(ctx, cid, 2); err != nil {
		t.Fatalf("CompleteIngressBatch(2) failed: %v", err)
	}
	if s.hasInbox(cid) {
		t.Fatal("expected inboxNonEmpty=false after draining seq 2")
	}

	// 2. Multi-collector concurrent stress test: 4 collectors x 80 batches with concurrent
	// IngestBatch, PendingIngressBatch polling, and CompleteIngress/CompleteIngressBatch.
	var wg sync.WaitGroup
	errCh := make(chan error, 8)
	for c := 0; c < 4; c++ {
		collectorID := fmt.Sprintf("stress-c%d", c)
		wg.Add(1)
		go func(id string) {
			defer wg.Done()
			for seq := uint64(1); seq <= 80; seq++ {
				ts := base.UnixMilli() + int64(seq)*1000
				if _, err := s.IngestBatch(ctx, []pipeline.Message{msg(id, seq, ts)}); err != nil {
					errCh <- fmt.Errorf("%s seq=%d IngestBatch: %w", id, seq, err)
					return
				}
				if !s.hasInbox(id) {
					errCh <- fmt.Errorf("%s seq=%d inboxNonEmpty=false immediately after IngestBatch", id, seq)
					return
				}
				p, err := s.PendingIngressBatch(ctx, id)
				if err != nil || p.Through != seq || len(p.Messages) != 1 {
					errCh <- fmt.Errorf("%s seq=%d PendingIngressBatch=%+v err=%v", id, seq, p, err)
					return
				}
				if seq%2 == 0 {
					if err := s.CompleteIngress(ctx, id, seq); err != nil {
						errCh <- fmt.Errorf("%s seq=%d CompleteIngress: %w", id, seq, err)
						return
					}
				} else {
					if err := s.CompleteIngressBatch(ctx, id, seq); err != nil {
						errCh <- fmt.Errorf("%s seq=%d CompleteIngressBatch: %w", id, seq, err)
						return
					}
				}
				if s.hasInbox(id) {
					errCh <- fmt.Errorf("%s seq=%d inboxNonEmpty=true after completing only batch", id, seq)
					return
				}
			}
		}(collectorID)
	}
	wg.Wait()
	close(errCh)
	for err := range errCh {
		t.Fatal(err)
	}
	if n := count(t, s, "collector_inbox"); n != 0 {
		t.Fatalf("expected empty collector_inbox after stress run, got %d", n)
	}
}

func TestExtractArchiveOverlapSkipHashAndBoundedSeenKeys(t *testing.T) {
	ctx := context.Background()

	// 1. Unit test computeChunkOverlaps on disjoint, overlapping, nested, and malformed ranges.
	disjoint := []ArchiveChunkMeta{
		{ID: "a", MinTS: 10, MaxTS: 20},
		{ID: "b", MinTS: 21, MaxTS: 30},
		{ID: "c", MinTS: 31, MaxTS: 40},
	}
	if got := computeChunkOverlaps(disjoint); !reflect.DeepEqual(got, []bool{false, false, false}) {
		t.Fatalf("disjoint overlaps=%v, want [false false false]", got)
	}
	mixed := []ArchiveChunkMeta{
		{ID: "a", MinTS: 10, MaxTS: 20},
		{ID: "b", MinTS: 30, MaxTS: 100},
		{ID: "c", MinTS: 40, MaxTS: 60},
		{ID: "d", MinTS: 80, MaxTS: 90},
		{ID: "e", MinTS: 200, MaxTS: 250},
	}
	if got := computeChunkOverlaps(mixed); !reflect.DeepEqual(got, []bool{false, true, true, true, false}) {
		t.Fatalf("mixed overlaps=%v, want [false true true true false]", got)
	}

	// 2. Non-overlapping chunks must compute 0 SHA-256 hashes and keep seenKeys empty.
	disjointDir := filepath.Join(t.TempDir(), "disjoint")
	nowMS := time.Date(2026, 12, 10, 0, 0, 0, 0, time.UTC).UnixMilli()
	makeRec := func(ts int64, state string) ArchiveRecord {
		return ArchiveRecord{
			Table:       "target_status",
			CollectorID: "c1",
			TargetID:    "t1",
			TS:          ts,
			Row:         map[string]any{"collector_id": "c1", "target_id": "t1", "ts": ts, "state": state, "detail": "{}"},
		}
	}
	for c := 0; c < 4; c++ {
		recs := make([]ArchiveRecord, 0, 25)
		for i := 0; i < 25; i++ {
			ts := nowMS - int64(10-c)*86_400_000 + int64(i)*60_000
			recs = append(recs, makeRec(ts, "up"))
		}
		if _, err := writeVerifiedArchiveChunks(ctx, disjointDir, "raw", recs, nowMS+int64(c)); err != nil {
			t.Fatal(err)
		}
	}
	var disjointStats archiveExtractStats
	resDisjoint, err := extractArchiveFromDirTracked(ctx, disjointDir, ArchiveExtractQuery{Limit: 10, Offset: 5}, &disjointStats)
	if err != nil {
		t.Fatal(err)
	}
	if disjointStats.hashesComputed != 0 || disjointStats.maxSeenKeys != 0 {
		t.Fatalf("non-overlapping chunks should not hash or retain seenKeys, got %+v", disjointStats)
	}
	if resDisjoint.Returned != 10 || !resDisjoint.Truncated || resDisjoint.ChunksScanned != 1 {
		t.Fatalf("unexpected disjoint result: %+v", resDisjoint)
	}

	// 3. Exact boundary dedup across overlapping chunks: 10 distinct records split across two
	// overlapping chunks ([0..6] and [3..9], 14 lines total) with keepCap=10 must report
	// Total=10, Truncated=false, Returned=10, ChunksScanned=2.
	boundaryDir := filepath.Join(t.TempDir(), "boundary")
	baseRecs := make([]ArchiveRecord, 0, 10)
	for i := 0; i < 10; i++ {
		baseRecs = append(baseRecs, makeRec(nowMS-500_000+int64(i)*1000, "up"))
	}
	if _, err := writeVerifiedArchiveChunks(ctx, boundaryDir, "raw", baseRecs[:7], nowMS+1); err != nil {
		t.Fatal(err)
	}
	if _, err := writeVerifiedArchiveChunks(ctx, boundaryDir, "raw", baseRecs[3:], nowMS+2); err != nil {
		t.Fatal(err)
	}
	var boundaryStats archiveExtractStats
	resBoundary, err := extractArchiveFromDirTracked(ctx, boundaryDir, ArchiveExtractQuery{Limit: 10, Offset: 0}, &boundaryStats)
	if err != nil {
		t.Fatal(err)
	}
	if resBoundary.Total != 10 || resBoundary.Returned != 10 || resBoundary.Truncated || resBoundary.ChunksScanned != 2 {
		t.Fatalf("overlapping duplicate boundary should not truncate: %+v", resBoundary)
	}
	if boundaryStats.maxSeenKeys != 10 {
		t.Fatalf("expected maxSeenKeys=10 at exact boundary, got %+v", boundaryStats)
	}

	// 4. Overlapping chunks with 300 reverse-ordered rows forcing repeated heap evictions:
	// seenKeys must stay strictly <= keepCap (O(keepCap) RAM).
	overlapDir := filepath.Join(t.TempDir(), "overlap-bounded")
	overlapBase := nowMS - 10_000_000
	chunkA := make([]ArchiveRecord, 0, 300)
	chunkB := make([]ArchiveRecord, 0, 310)
	for i := 0; i < 300; i++ {
		chunkA = append(chunkA, makeRec(overlapBase+10_000+int64(i)*10, "up"))
	}
	for i := 299; i >= 0; i-- {
		chunkB = append(chunkB, makeRec(overlapBase+10_000+int64(i)*10, "up"))
	}
	for i := 0; i < 10; i++ {
		chunkB = append(chunkB, makeRec(overlapBase+9_900+int64(i)*10, "down"))
	}
	if _, err := writeVerifiedArchiveChunks(ctx, overlapDir, "raw", chunkA, nowMS+10); err != nil {
		t.Fatal(err)
	}
	if _, err := writeVerifiedArchiveChunks(ctx, overlapDir, "raw", chunkB, nowMS+11); err != nil {
		t.Fatal(err)
	}
	const keepCap = 10
	var overlapStats archiveExtractStats
	resOverlap, err := extractArchiveFromDirTracked(ctx, overlapDir, ArchiveExtractQuery{Limit: keepCap, Offset: 0}, &overlapStats)
	if err != nil {
		t.Fatal(err)
	}
	if resOverlap.Returned != keepCap || !resOverlap.Truncated {
		t.Fatalf("unexpected overlap result: %+v", resOverlap)
	}
	for i := 0; i < keepCap; i++ {
		wantTS := overlapBase + 9_900 + int64(i)*10
		if resOverlap.Records[i].TS != wantTS {
			t.Fatalf("overlap record[%d].TS=%d, want %d", i, resOverlap.Records[i].TS, wantTS)
		}
	}
	if overlapStats.maxSeenKeys > keepCap {
		t.Fatalf("seenKeys exceeded keepCap=%d: got maxSeenKeys=%d", keepCap, overlapStats.maxSeenKeys)
	}

	// 5. Ascending overlapping chunks (600 rows across 2 overlapping chunks, both scanned):
	// duplicates in top-K are deduplicated, maxSeenKeys <= keepCap, and rejected records beyond
	// keepCap skip SHA-256 hashing completely.
	ascOverlapDir := filepath.Join(t.TempDir(), "overlap-asc")
	ascA := make([]ArchiveRecord, 0, 300)
	ascB := make([]ArchiveRecord, 0, 300)
	for i := 0; i < 300; i++ {
		ascA = append(ascA, makeRec(overlapBase+20_000+int64(i)*10, "up"))
	}
	for i := 5; i < 305; i++ {
		ascB = append(ascB, makeRec(overlapBase+20_000+int64(i)*10, "up"))
	}
	if _, err := writeVerifiedArchiveChunks(ctx, ascOverlapDir, "raw", ascA, nowMS+20); err != nil {
		t.Fatal(err)
	}
	if _, err := writeVerifiedArchiveChunks(ctx, ascOverlapDir, "raw", ascB, nowMS+21); err != nil {
		t.Fatal(err)
	}
	var ascStats archiveExtractStats
	resAsc, err := extractArchiveFromDirTracked(ctx, ascOverlapDir, ArchiveExtractQuery{Limit: keepCap, Offset: 0}, &ascStats)
	if err != nil {
		t.Fatal(err)
	}
	if resAsc.Returned != keepCap || !resAsc.Truncated || resAsc.ChunksScanned != 2 {
		t.Fatalf("unexpected ascending overlap result: %+v", resAsc)
	}
	for i := 0; i < keepCap; i++ {
		wantTS := overlapBase + 20_000 + int64(i)*10
		if resAsc.Records[i].TS != wantTS {
			t.Fatalf("asc overlap record[%d].TS=%d, want %d", i, resAsc.Records[i].TS, wantTS)
		}
	}
	if ascStats.maxSeenKeys > keepCap {
		t.Fatalf("asc overlap seenKeys exceeded keepCap=%d: got %+v", keepCap, ascStats)
	}
	// Out of 600 lines across 2 overlapping chunks, only the first ~11 in chunk A + ~5 overlapping
	// in chunk B need hashing; the remaining ~584 rejected lines skip SHA-256 entirely.
	if ascStats.hashesComputed >= 40 {
		t.Fatalf("expected rejected records in overlapping chunks to skip hashing, got hashesComputed=%d", ascStats.hashesComputed)
	}
}

func TestLoadReplayScriptMetricsPriorGapNoWideScan(t *testing.T) {
	ctx := context.Background()
	since := int64(2_000_000_000_000)
	until := since + 30*60_000
	priorTS := since - 20*60*60_000 // 20h before since
	s := openStore(t, Options{Now: func() time.Time { return time.UnixMilli(until) }, DisableMaintenance: true})

	if err := s.operation(ctx, func(ctx context.Context, tx *sql.Tx) error {
		if _, err := tx.ExecContext(ctx, `INSERT INTO collectors(id,hostname) VALUES('c1','host1')`); err != nil {
			return err
		}
		// Prior-baseline script probe 20h before since + in-window script probes.
		for _, ts := range []int64{priorTS, since + 60_000, since + 120_000} {
			if _, err := tx.ExecContext(ctx, `INSERT INTO probe_results(collector_id,target_id,probe,ts,ok,latency_ms,error,type,message,tls_not_after,tls_subject) VALUES('c1','app','0',?,1,12,'','script','ok',0,'')`, ts); err != nil {
				return err
			}
		}
		if _, err := tx.ExecContext(ctx, `INSERT INTO script_metrics(collector_id,target_id,probe,ts,name,value) VALUES('c1','app','0',?,'queue',1.5),('c1','app','0',?,'queue',3.0),('c1','app','0',?,'queue',4.5)`, priorTS, since+60_000, since+120_000); err != nil {
			return err
		}
		// Decoy script_metrics scattered across the 20h gap (not referenced by any loaded probe_results).
		for i := 1; i <= 50; i++ {
			gapTS := priorTS + int64(i)*15*60_000
			if _, err := tx.ExecContext(ctx, `INSERT INTO script_metrics(collector_id,target_id,probe,ts,name,value) VALUES('c1','app','0',?,'queue',999.0)`, gapTS); err != nil {
				return err
			}
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}

	view, err := OpenViewWithClock(ctx, s.path, func() time.Time { return time.UnixMilli(until) })
	if err != nil {
		t.Fatal(err)
	}
	defer view.Close()

	rule := config.Rule{ID: "r-script-gap", Target: "app", Metric: "script.queue"}
	data, err := view.LoadReplay(ctx, rule, since, until)
	if err != nil {
		t.Fatalf("LoadReplay failed: %v", err)
	}
	got := map[int64]float64{}
	for _, m := range data.Messages {
		if m.Kind == pipeline.KindProbeResult && m.ProbeResult != nil {
			got[m.TS] = m.ProbeResult.Metrics["queue"]
		}
	}
	want := map[int64]float64{
		priorTS:         1.5,
		since + 60_000:  3.0,
		since + 120_000: 4.5,
	}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("LoadReplay script metrics mismatch: got=%v want=%v", got, want)
	}

	// Verify the UNION ALL script_metrics query plan uses script_metrics_target_time in both
	// branches with zero temp B-tree sort.
	plan := explainPlan(t, view.db, `SELECT probe,ts,name,value FROM script_metrics WHERE collector_id=? AND target_id=? AND ts IN (?)
UNION ALL
SELECT probe,ts,name,value FROM script_metrics WHERE collector_id=? AND target_id=? AND ts>=? AND ts<=?`, "c1", "app", priorTS, "c1", "app", since+60_000, since+120_000)
	if strings.Count(plan, "USING INDEX script_metrics_target_time") < 2 {
		t.Fatalf("expected both branches of script_metrics UNION ALL to use script_metrics_target_time:\n%s", plan)
	}
	if strings.Contains(plan, "USE TEMP B-TREE") {
		t.Fatalf("expected no temp B-tree sort in script_metrics UNION ALL:\n%s", plan)
	}
}
