// Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor

package store

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/LFenX/lg-monitor/internal/config"
)

const (
	// jobEventRetention is how long batch job events are kept.
	jobEventRetention = 400 * 24 * time.Hour
	// idleNetworkCleanupInterval throttles legacy 0/0 adapter scans to once a day once caught up.
	idleNetworkCleanupInterval = 24 * time.Hour
	// autoInventorySnapshotKeep retains recent full inventory snapshots while inventory_current and
	// inventory_changes keep the live baseline and complete diff history.
	autoInventorySnapshotKeep = 6 * time.Hour
	// autoVacuumCooldown prevents repeated full-database VACUUM cycles under steady churn.
	autoVacuumCooldown     = 30 * time.Minute
	autoVacuumFailureDelay = 5 * time.Minute
	autoVacuumMinFree      = 2048 // ~8 MiB at 4 KiB pages (when >= 20% of DB)
	autoVacuumHardFree     = 8192 // ~32 MiB at 4 KiB pages (regardless of ratio)
	archiveCleanInterval   = time.Hour
	sqliteOptimizeInterval = 6 * time.Hour
)

func (s *Store) SetRetention(policy config.Retention) error {
	value, err := policy.Effective()
	if err != nil {
		return err
	}
	s.retentionMu.Lock()
	s.retention = value
	s.retentionMu.Unlock()
	return nil
}

func (s *Store) maintenanceOperation(ctx context.Context, action func(context.Context, *sql.Tx) error) error {
	return s.maintenanceOperationWithPostCommit(ctx, action, nil)
}

func (s *Store) maintenanceOperationWithPostCommit(ctx context.Context, action func(context.Context, *sql.Tx) error, postCommit func()) error {
	req := request{action: action, postCommit: postCommit, done: make(chan error, 1), ctx: ctx}
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-s.stopping:
		return s.stoppedError()
	case s.maintenance <- req:
	}
	select {
	case err := <-req.done:
		return err
	case <-ctx.Done():
		return ctx.Err()
	case <-s.stopping:
		return s.stoppedError()
	}
}

func (s *Store) rawMaintenanceOperation(ctx context.Context, action func(context.Context, *sql.DB) error) error {
	req := request{rawAction: action, done: make(chan error, 1), ctx: ctx}
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-s.stopping:
		return s.stoppedError()
	case s.maintenance <- req:
	}
	select {
	case err := <-req.done:
		return err
	case <-ctx.Done():
		return ctx.Err()
	case <-s.stopping:
		return s.stoppedError()
	}
}

func (s *Store) maintenanceLoop(ctx context.Context, ticker Ticker) {
	defer close(s.maintenanceDone)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-s.tasksArrived:
			// Without this, scheduled tasks wait up to a minute after start before their state is known.
			runCtx, cancel := context.WithTimeout(ctx, 20*time.Second)
			err := s.recordTasks(runCtx, s.now().UnixMilli())
			cancel()
			if err != nil && ctx.Err() == nil {
				s.logger.Warn("Recording task states after the first inventory failed; retrying next minute", "error", err)
			}
		case <-ticker.Ticks():
			runCtx, cancel := context.WithTimeout(ctx, 50*time.Second)
			err := s.Prune(runCtx)
			cancel()
			if err != nil && ctx.Err() == nil {
				s.logger.Warn("Background aggregation or retention failed; retrying next minute", "error", err)
				// Partial prune runs that timed out may still have freed thousands of pages; still check freelist.
				if !errors.Is(err, context.DeadlineExceeded) {
					continue
				}
			}
			s.autoVacuumIfBloated(ctx)
		}
	}
}

// MaintenanceStats reports the most recent timestamps of background store housekeeping.
type MaintenanceStats struct {
	LastPruneAt         int64 `json:"lastPruneAt,omitempty"`
	LastVacuumAt        int64 `json:"lastVacuumAt,omitempty"`
	LastArchiveAt       int64 `json:"lastArchiveAt,omitempty"`
	LastArchivedRecords int   `json:"lastArchivedRecords,omitempty"`
}

func (s *Store) MaintenanceStats() MaintenanceStats {
	s.rollupMu.Lock()
	defer s.rollupMu.Unlock()
	return MaintenanceStats{
		LastPruneAt:         s.lastPruneAt,
		LastVacuumAt:        s.lastVacuum,
		LastArchiveAt:       s.lastArchiveAt,
		LastArchivedRecords: s.lastArchivedRecords,
	}
}

// autoVacuumIfBloated shrinks oversized physical WAL files and reclaims SQLite freelist pages when
// deleted rows leave >= 8 MiB (2048 pages) and >= 20% of the database file, or >= 32 MiB (8192 pages)
// regardless of ratio. Databases with auto_vacuum=INCREMENTAL reclaim pages in bounded 2000-page chunks;
// legacy auto_vacuum=0 databases convert once to INCREMENTAL when bloated, then use incremental vacuum thereafter.
func (s *Store) autoVacuumIfBloated(ctx context.Context) {
	s.reclaimFreelist(ctx, false)
}

const incrementalVacuumPages = 2000

func (s *Store) reclaimFreelist(ctx context.Context, drainAll bool) {
	if !s.vacuuming.CompareAndSwap(false, true) {
		return
	}
	defer s.vacuuming.Store(false)

	if s.walFileSize() >= walTruncateBytes {
		walCtx, cancel := context.WithTimeout(ctx, time.Minute)
		_ = s.truncateWALWithRetry(walCtx)
		cancel()
	}

	now := s.now().UnixMilli()
	var autoVac, pages, free, pageSize int64
	if err := s.maintenanceView.db.QueryRowContext(ctx, `SELECT (SELECT auto_vacuum FROM pragma_auto_vacuum()), (SELECT page_count FROM pragma_page_count()), (SELECT freelist_count FROM pragma_freelist_count()), (SELECT page_size FROM pragma_page_size())`).Scan(&autoVac, &pages, &free, &pageSize); err != nil {
		return
	}
	if !(free >= autoVacuumMinFree && free*5 >= pages) && free < autoVacuumHardFree {
		return
	}

	if autoVac == 2 {
		// Incremental auto_vacuum: reclaim bounded chunks without blocking writers for minutes.
		s.rollupMu.Lock()
		recentFailure := !drainAll && s.lastVacuumAttempt > 0 && now-s.lastVacuumAttempt < int64(autoVacuumFailureDelay/time.Millisecond)
		s.rollupMu.Unlock()
		if recentFailure {
			return
		}
		maxSteps := 1
		if drainAll {
			maxSteps = 64
		}
		prevFree := free
		reclaimedAny := false
		for step := 0; step < maxSteps && ctx.Err() == nil; step++ {
			stepCtx, cancel := context.WithTimeout(ctx, 30*time.Second)
			err := s.rawMaintenanceOperation(stepCtx, func(ctx context.Context, db *sql.DB) error {
				_, err := db.ExecContext(ctx, fmt.Sprintf("PRAGMA incremental_vacuum(%d)", incrementalVacuumPages))
				return err
			})
			cancel()
			if err != nil {
				s.rollupMu.Lock()
				s.lastVacuumAttempt = now
				s.rollupMu.Unlock()
				if ctx.Err() == nil {
					s.logger.Warn("Incremental database vacuum did not complete; will retry later", "pages", pages, "freelistPages", prevFree, "error", err)
				}
				break
			}
			reclaimedAny = true
			var curFree int64
			if err := s.maintenanceView.db.QueryRowContext(ctx, `SELECT freelist_count FROM pragma_freelist_count()`).Scan(&curFree); err != nil {
				break
			}
			stop := !drainAll || curFree < 64 || curFree >= prevFree
			prevFree = curFree
			if stop {
				break
			}
		}
		if reclaimedAny {
			s.rollupMu.Lock()
			s.lastVacuum = now
			s.lastVacuumAttempt = 0
			s.rollupMu.Unlock()
			dbCompactGen.Add(1)
			walCtx, cancelWAL := context.WithTimeout(ctx, time.Minute)
			_ = s.truncateWALWithRetry(walCtx)
			cancelWAL()
			s.logger.Info("Reclaimed database freelist pages incrementally", "pagesBefore", pages, "freelistBefore", free, "freelistAfter", prevFree, "pageSize", pageSize)
		}
		return
	}

	// Legacy database with auto_vacuum = 0: throttle and convert once to INCREMENTAL via VACUUM.
	s.rollupMu.Lock()
	if (s.lastVacuum > 0 && now-s.lastVacuum < int64(autoVacuumCooldown/time.Millisecond)) ||
		(s.lastVacuumAttempt > 0 && now-s.lastVacuumAttempt < int64(autoVacuumFailureDelay/time.Millisecond)) {
		s.rollupMu.Unlock()
		return
	}
	s.lastVacuumAttempt = now
	s.rollupMu.Unlock()

	timeout := 5 * time.Minute
	if pages*pageSize > 512*1024*1024 {
		timeout = 8 * time.Minute
	}
	vacCtx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	_ = s.Checkpoint(vacCtx, "PASSIVE")
	if err := s.rawMaintenanceOperation(vacCtx, func(ctx context.Context, db *sql.DB) error {
		if _, err := db.ExecContext(ctx, "PRAGMA auto_vacuum = INCREMENTAL"); err != nil {
			return err
		}
		_, err := db.ExecContext(ctx, "VACUUM")
		return err
	}); err == nil {
		s.rollupMu.Lock()
		s.lastVacuum = now
		s.lastVacuumAttempt = 0
		s.rollupMu.Unlock()
		dbCompactGen.Add(1)
		// Give WAL truncation its own timeout so a long VACUUM does not starve post-VACUUM truncation.
		walCtx, cancelWAL := context.WithTimeout(ctx, time.Minute)
		_ = s.truncateWALWithRetry(walCtx)
		cancelWAL()
		s.logger.Info("Converted legacy database to incremental auto_vacuum and reclaimed freelist pages", "pagesBefore", pages, "freelistPages", free, "reclaimedBytes", free*pageSize)
	} else if ctx.Err() == nil {
		s.logger.Warn("Automatic database vacuum did not complete; will retry later", "pages", pages, "freelistPages", free, "error", err)
	}
}

// AutoCleanBloated runs safe, bounded background reclamation: legacy 0/0 idle-adapter pruning,
// redundant old inventory snapshot trimming, archive TTL + disk-budget enforcement, physical WAL
// truncation, and freelist VACUUM when bloated. It returns the net byte reduction across lgmon.db*.
func (s *Store) AutoCleanBloated(ctx context.Context) (int64, error) {
	before := s.dbFilesSize()
	select {
	case <-ctx.Done():
		return 0, ctx.Err()
	case <-s.stopping:
		return 0, s.stoppedError()
	case s.maintenanceGate <- struct{}{}:
		func() {
			defer func() { <-s.maintenanceGate }()
			idleCtx, cancelIdle := context.WithTimeout(ctx, 30*time.Second)
			_ = s.purgeLegacyIdleNetworkMetrics(idleCtx, false)
			cancelIdle()

			snapCtx, cancelSnap := context.WithTimeout(ctx, 15*time.Second)
			_ = s.trimOldInventorySnapshots(snapCtx, s.now().UnixMilli())
			cancelSnap()

			s.retentionMu.RLock()
			archiveTTL := s.retention.Archive
			s.retentionMu.RUnlock()
			archCtx, cancelArch := context.WithTimeout(ctx, 15*time.Second)
			_ = s.cleanExpiredArchives(archCtx, archiveTTL, s.now().UnixMilli())
			cancelArch()
		}()
	}
	s.reclaimFreelist(ctx, true)
	after := s.dbFilesSize()
	if before > after {
		return before - after, nil
	}
	return 0, nil
}

// purgeLegacyIdleNetworkMetrics deletes permanently idle 0/0 virtual network adapter rows recorded by
// older lgmon versions so they neither bloat lgmon.db nor get archived into data/archives.
func (s *Store) purgeLegacyIdleNetworkMetrics(ctx context.Context, force bool) error {
	now := s.now().UnixMilli()
	if !force {
		s.rollupMu.Lock()
		recent := s.lastIdleNetClean > 0 && now-s.lastIdleNetClean < int64(idleNetworkCleanupInterval/time.Millisecond)
		s.rollupMu.Unlock()
		if recent {
			return nil
		}
	}
	var totalDeleted int64
	if s.hasMatchingRows(ctx, `SELECT EXISTS(SELECT 1 FROM network_metrics WHERE bytes_sent=0 AND bytes_received=0 AND send_bytes_per_sec=0 AND receive_bytes_per_sec=0)`) {
		deleted, err := s.maintenanceBatchesCount(ctx, `DELETE FROM network_metrics WHERE rowid IN (SELECT rowid FROM network_metrics WHERE bytes_sent=0 AND bytes_received=0 AND send_bytes_per_sec=0 AND receive_bytes_per_sec=0 LIMIT 5000)`)
		totalDeleted += deleted
		if err != nil {
			return err
		}
	}
	for _, table := range []string{"metric_minute", "metric_hour"} {
		type idleAdapter struct{ collector, resource string }
		var adapters []idleAdapter
		rows, qErr := s.maintenanceView.db.QueryContext(ctx, `SELECT collector_id, resource FROM `+table+` WHERE source_table='network_metrics' GROUP BY collector_id, resource HAVING max(max_value)=0 AND min(max_value)=0 AND max(sum_value)=0 AND min(sum_value)=0`)
		if qErr != nil {
			return qErr
		}
		for rows.Next() {
			var a idleAdapter
			if scanErr := rows.Scan(&a.collector, &a.resource); scanErr == nil {
				adapters = append(adapters, a)
			}
		}
		iterErr := rows.Err()
		_ = rows.Close()
		if iterErr != nil {
			return iterErr
		}
		for _, a := range adapters {
			n, delErr := s.maintenanceBatchesCount(ctx, `DELETE FROM `+table+` WHERE rowid IN (SELECT rowid FROM `+table+` WHERE source_table='network_metrics' AND collector_id=? AND resource=? AND sum_value=0 AND max_value=0 LIMIT 5000)`, a.collector, a.resource)
			totalDeleted += n
			if delErr != nil {
				return delErr
			}
		}
	}
	s.rollupMu.Lock()
	s.lastIdleNetClean = now
	s.rollupMu.Unlock()
	if totalDeleted > 0 {
		s.logger.Info("Purged legacy idle network adapter metrics", "deletedRows", totalDeleted)
	}
	return nil
}

func (s *Store) trimOldInventorySnapshots(ctx context.Context, now int64) error {
	invCutoff := now - int64(autoInventorySnapshotKeep/time.Millisecond)
	if !s.hasMatchingRows(ctx, `SELECT EXISTS(SELECT 1 FROM inventory_snapshots s WHERE s.ts<? AND s.ts<(SELECT max(l.ts) FROM inventory_snapshots l WHERE l.collector_id=s.collector_id AND l.kind=s.kind AND l.scope=s.scope))`, invCutoff) {
		return nil
	}
	return s.maintenanceBatches(ctx, `DELETE FROM inventory_snapshots WHERE rowid IN (SELECT s.rowid FROM inventory_snapshots s WHERE s.ts<? AND s.ts<(SELECT max(l.ts) FROM inventory_snapshots l WHERE l.collector_id=s.collector_id AND l.kind=s.kind AND l.scope=s.scope) LIMIT 5000)`, invCutoff)
}

// hasMatchingRows checks on the read-only maintenance connection whether a cleanup table has any rows
// before acquiring the single writer lock, avoiding ~15 idle BEGIN IMMEDIATE transactions every minute.
func (s *Store) hasMatchingRows(ctx context.Context, existsQuery string, args ...any) bool {
	var found bool
	if err := s.maintenanceView.db.QueryRowContext(ctx, existsQuery, args...).Scan(&found); err != nil {
		return true
	}
	return found
}

func (s *Store) truncateWALWithRetry(ctx context.Context) error {
	delay := 100 * time.Millisecond
	var lastErr error
	for attempt := 0; attempt < 5; attempt++ {
		busy, logPages, copied, err := s.checkpointStats(ctx, "TRUNCATE")
		if err == nil && busy == 0 && (logPages == 0 || copied == logPages) {
			return nil
		}
		lastErr = err
		timer := time.NewTimer(delay)
		select {
		case <-ctx.Done():
			timer.Stop()
			return ctx.Err()
		case <-timer.C:
		}
		delay = min(delay*2, 800*time.Millisecond)
	}
	_, _, _, _ = s.checkpointStats(ctx, "PASSIVE")
	return lastErr
}

// Compact prunes expired samples, purges legacy idle 0/0 network adapter rows, trims bulky historical
// full-table inventory snapshots beyond 6 hours, runs SQLite VACUUM on the writer connection, and truncates WAL.
func (s *Store) Compact(ctx context.Context) error {
	if err := s.Prune(ctx); err != nil {
		s.logger.Warn("Pre-compact prune returned warning", "error", err)
	}
	_ = s.purgeLegacyIdleNetworkMetrics(ctx, true)
	now := s.now().UnixMilli()
	_ = s.trimOldInventorySnapshots(ctx, now)
	_ = s.Checkpoint(ctx, "PASSIVE")
	if err := s.rawMaintenanceOperation(ctx, func(ctx context.Context, db *sql.DB) error {
		var autoVac int64
		if err := db.QueryRowContext(ctx, "PRAGMA auto_vacuum").Scan(&autoVac); err == nil && autoVac != 2 {
			if _, err := db.ExecContext(ctx, "PRAGMA auto_vacuum = INCREMENTAL"); err != nil {
				return err
			}
		}
		_, err := db.ExecContext(ctx, "VACUUM")
		return err
	}); err != nil {
		return fmt.Errorf("压缩监控数据库失败：%w", err)
	}
	_ = s.truncateWALWithRetry(ctx)
	s.rollupMu.Lock()
	s.lastVacuum = now
	s.rollupMu.Unlock()
	dbCompactGen.Add(1)
	return nil
}

func (s *Store) Prune(ctx context.Context) error { return s.maintain(ctx, s.aggregates) }

func (s *Store) maintain(ctx context.Context, source aggregateSource) error {
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-s.stopping:
		return s.stoppedError()
	case s.maintenanceGate <- struct{}{}:
		defer func() { <-s.maintenanceGate }()
	}
	if err := s.Flush(ctx); err != nil {
		return err
	}
	now := s.now().UnixMilli()
	for _, level := range []string{"minute", "hour"} {
		for {
			if err := ctx.Err(); err != nil {
				return err
			}
			bucket, found, err := source.Next(ctx, level, now)
			if err != nil {
				return err
			}
			if !found {
				break
			}
			if err := s.commitAggregate(ctx, bucket); err != nil {
				return err
			}
		}
	}
	if err := s.recordTasks(ctx, now); err != nil {
		return err
	}
	if err := s.rollupStatus(ctx, now); err != nil {
		return err
	}
	if err := s.cleanExpired(ctx, now); err != nil {
		return err
	}
	s.rollupMu.Lock()
	s.lastPruneAt = now
	s.rollupMu.Unlock()
	return nil
}

func (s *Store) commitAggregate(ctx context.Context, bucket aggregateBucket) error {
	return s.maintenanceOperation(ctx, func(ctx context.Context, tx *sql.Tx) error {
		var version int64
		if err := tx.QueryRowContext(ctx, `SELECT version FROM rollup_dirty WHERE source_table=? AND level=? AND ts=?`, bucket.source, bucket.level, bucket.ts).Scan(&version); err != nil {
			if errors.Is(err, sql.ErrNoRows) {
				return nil
			}
			return fmt.Errorf("检查汇总版本失败：%w", err)
		}
		// A writer may have committed after the read snapshot; rebuild instead of publishing stale totals.
		if version != bucket.version {
			return nil
		}
		if !bucket.finalized {
			query, args := "DELETE FROM metric_"+bucket.level+" WHERE source_table=? AND ts=?", []any{bucket.source, bucket.ts}
			if bucket.source == "probe_results" {
				query, args = "DELETE FROM probe_"+bucket.level+" WHERE ts=?", []any{bucket.ts}
			}
			if _, err := tx.ExecContext(ctx, query, args...); err != nil {
				return fmt.Errorf("替换时间桶旧汇总失败：%w", err)
			}
			metric, err := tx.PrepareContext(ctx, "INSERT INTO metric_"+bucket.level+"(source_table,collector_id,target_id,name,resource,probe,ts,samples,sum_value,max_value) VALUES(?,?,?,?,?,?,?,?,?,?)")
			if err != nil {
				return fmt.Errorf("准备指标汇总写入失败：%w", err)
			}
			defer metric.Close()
			for _, row := range bucket.metrics {
				if _, err := metric.ExecContext(ctx, bucket.source, row.collector, row.target, row.name, row.resource, row.probe, bucket.ts, row.samples, row.sum, row.maximum); err != nil {
					return fmt.Errorf("保存指标汇总失败：%w", err)
				}
			}
			probe, err := tx.PrepareContext(ctx, "INSERT INTO probe_"+bucket.level+"(collector_id,target_id,probe,ts,samples,successes,latency_sum) VALUES(?,?,?,?,?,?,?)")
			if err != nil {
				return fmt.Errorf("准备探测汇总写入失败：%w", err)
			}
			defer probe.Close()
			for _, row := range bucket.probes {
				if _, err := probe.ExecContext(ctx, row.collector, row.target, row.probe, bucket.ts, row.samples, row.successes, row.sum); err != nil {
					return fmt.Errorf("保存探测汇总失败：%w", err)
				}
			}
			if _, err := tx.ExecContext(ctx, `INSERT INTO rollup_state(source_table,level,ts) VALUES(?,?,?) ON CONFLICT DO NOTHING`, bucket.source, bucket.level, bucket.ts); err != nil {
				return fmt.Errorf("保存时间桶汇总状态失败：%w", err)
			}
			if bucket.level == "minute" {
				if _, err := tx.ExecContext(ctx, `INSERT INTO rollup_dirty(source_table,level,ts,version) VALUES(?,'hour',?,1) ON CONFLICT(source_table,level,ts) DO UPDATE SET version=version+1`, bucket.source, floorBucket(bucket.ts, hourMS)); err != nil {
					return fmt.Errorf("标记小时汇总更新失败：%w", err)
				}
			}
		}
		if _, err := tx.ExecContext(ctx, `DELETE FROM rollup_dirty WHERE source_table=? AND level=? AND ts=? AND version=?`, bucket.source, bucket.level, bucket.ts, version); err != nil {
			return fmt.Errorf("清除已汇总时间桶失败：%w", err)
		}
		return nil
	})
}

func (s *Store) maintenanceBatches(ctx context.Context, query string, args ...any) error {
	_, err := s.maintenanceBatchesCount(ctx, query, args...)
	return err
}

func (s *Store) maintenanceBatchesCount(ctx context.Context, query string, args ...any) (int64, error) {
	var total int64
	for {
		var affected int64
		if err := s.maintenanceOperation(ctx, func(ctx context.Context, tx *sql.Tx) error {
			result, err := tx.ExecContext(ctx, query, args...)
			if err != nil {
				return fmt.Errorf("清理分批数据失败：%w", err)
			}
			affected, err = result.RowsAffected()
			if err != nil {
				return fmt.Errorf("读取后台批次结果失败：%w", err)
			}
			return nil
		}); err != nil {
			return total, err
		}
		total += affected
		if affected == 0 {
			return total, nil
		}
	}
}

func (s *Store) deleteArchivedRowIDs(ctx context.Context, table string, rowIDs []int64) error {
	for start := 0; start < len(rowIDs); start += 500 {
		chunk := rowIDs[start:min(len(rowIDs), start+500)]
		placeholders := strings.Repeat("?,", len(chunk)-1) + "?"
		args := make([]any, len(chunk))
		for i, id := range chunk {
			args[i] = id
		}
		if err := s.maintenanceOperation(ctx, func(ctx context.Context, tx *sql.Tx) error {
			_, err := tx.ExecContext(ctx, `DELETE FROM `+table+` WHERE rowid IN (`+placeholders+`)`, args...)
			return err
		}); err != nil {
			return err
		}
	}
	return nil
}

func (s *Store) cleanExpired(ctx context.Context, now int64) error {
	s.retentionMu.RLock()
	policy := s.retention
	s.retentionMu.RUnlock()
	rawCutoff := floorBucket(now-policy.Raw.Milliseconds(), hourMS)
	minuteCutoff := floorBucket(now-policy.Minute.Milliseconds(), hourMS)
	hourCutoff := floorBucket(now-policy.Hour.Milliseconds(), hourMS)
	archiving := !s.disableArchive && s.archiveDir != "" && policy.Archive > 0
	wroteArchive := false
	// Active cards keep their deduplication receipts even when raw observations expire.
	if s.hasMatchingRows(ctx, `SELECT EXISTS(SELECT 1 FROM card_action_events e WHERE e.ts<? AND NOT EXISTS(SELECT 1 FROM alerts a WHERE a.id=e.alert_id AND a.state='firing'))`, rawCutoff) {
		if err := s.maintenanceBatches(ctx, `DELETE FROM card_action_events WHERE rowid IN (SELECT e.rowid FROM card_action_events e WHERE e.ts<? AND NOT EXISTS(SELECT 1 FROM alerts a WHERE a.id=e.alert_id AND a.state='firing') LIMIT 5000)`, rawCutoff); err != nil {
			return err
		}
	}
	if s.hasMatchingRows(ctx, `SELECT EXISTS(SELECT 1 FROM silences WHERE origin='feishu_card' AND ends_at<?)`, rawCutoff) {
		if err := s.maintenanceBatches(ctx, `DELETE FROM silences WHERE rowid IN (SELECT rowid FROM silences WHERE origin='feishu_card' AND ends_at<? LIMIT 5000)`, rawCutoff); err != nil {
			return err
		}
	}
	if s.hasMatchingRows(ctx, `SELECT EXISTS(SELECT 1 FROM silences WHERE ends_at<?)`, minuteCutoff) {
		if err := s.maintenanceBatches(ctx, `DELETE FROM silences WHERE rowid IN (SELECT rowid FROM silences WHERE ends_at<? LIMIT 5000)`, minuteCutoff); err != nil {
			return err
		}
	}
	// Batch job events are business history: kept for a year and a month whatever the raw policy.
	jobCutoff := now - jobEventRetention.Milliseconds()
	if s.hasMatchingRows(ctx, `SELECT EXISTS(SELECT 1 FROM job_events WHERE received_at<?)`, jobCutoff) {
		if err := s.maintenanceBatches(ctx, `DELETE FROM job_events WHERE (job_id,event_id) IN (SELECT job_id,event_id FROM job_events WHERE received_at<? LIMIT 5000)`, jobCutoff); err != nil {
			return err
		}
	}
	if err := s.trimOldInventorySnapshots(ctx, now); err != nil {
		return err
	}
	for _, table := range []string{"probe_results", "process_samples", "system_metrics", "disk_metrics", "network_metrics", "script_metrics", "target_status", "collector_events", "eventlog_events", "inventory_snapshots", "inventory_changes"} {
		needsArchive := archiving && (table == "probe_results" || table == "target_status" || table == "collector_events" || table == "eventlog_events" || table == "inventory_changes")
		if needsArchive {
			// Archive and immediately delete exact archived rowids so ts-ordered scans never delete unarchived rows.
			for {
				effectiveCutoff, dirty, err := s.effectiveRawCleanupCutoff(ctx, table, rawCutoff)
				if err != nil {
					return fmt.Errorf("检查 %s 归档水位失败：%w", table, err)
				}
				if dirty {
					break
				}
				_, archivedIDs, count, err := s.archiveExpiredBatchWithIDs(ctx, "raw", table, "ts<?", []any{effectiveCutoff}, now, archiveBatchLimit)
				if err != nil {
					return fmt.Errorf("归档 %s 历史数据失败：%w", table, err)
				}
				if len(archivedIDs) == 0 || count == 0 {
					if err := s.cleanRawTableBounded(ctx, table, rawCutoff, -1, true); err != nil {
						return fmt.Errorf("清理 %s 原始数据失败：%w", table, err)
					}
					break
				}
				wroteArchive = true
				if err := s.deleteArchivedRowIDs(ctx, table, archivedIDs); err != nil {
					return fmt.Errorf("清理 %s 原始数据失败：%w", table, err)
				}
				if err := s.cleanRawTableBounded(ctx, table, rawCutoff, -1, true); err != nil {
					return fmt.Errorf("更新 %s 原始水位失败：%w", table, err)
				}
				if count < archiveBatchLimit {
					break
				}
			}
			continue
		}
		if err := s.cleanRawTableBounded(ctx, table, rawCutoff, -1, false); err != nil {
			return fmt.Errorf("清理 %s 原始数据失败：%w", table, err)
		}
	}
	if s.hasMatchingRows(ctx, `SELECT EXISTS(SELECT 1 FROM rollup_state s JOIN raw_watermarks w ON w.table_name=s.source_table WHERE s.level='minute' AND s.finalized=0 AND s.ts<=w.raw_complete_from-60000)`) {
		if err := s.maintenanceBatches(ctx, `UPDATE rollup_state SET finalized=1 WHERE rowid IN
(SELECT s.rowid FROM rollup_state s JOIN raw_watermarks w ON w.table_name=s.source_table
WHERE s.level='minute' AND s.finalized=0 AND s.ts<=w.raw_complete_from-60000 LIMIT 5000)`); err != nil {
			return err
		}
	}
	hourFinalizeCutoff := minuteCutoff - hourMS
	if s.hasMatchingRows(ctx, `SELECT EXISTS(SELECT 1 FROM rollup_state s WHERE s.level='hour' AND s.finalized=0 AND s.ts<=? AND NOT EXISTS(SELECT 1 FROM rollup_dirty d WHERE d.source_table=s.source_table AND ((d.level='hour' AND d.ts=s.ts) OR (d.level='minute' AND d.ts>=s.ts AND d.ts<s.ts+3600000))))`, hourFinalizeCutoff) {
		if err := s.maintenanceBatches(ctx, `UPDATE rollup_state SET finalized=1 WHERE rowid IN
(SELECT s.rowid FROM rollup_state s WHERE s.level='hour' AND s.finalized=0 AND s.ts<=?
AND NOT EXISTS(SELECT 1 FROM rollup_dirty d WHERE d.source_table=s.source_table AND
((d.level='hour' AND d.ts=s.ts) OR (d.level='minute' AND d.ts>=s.ts AND d.ts<s.ts+3600000))) LIMIT 5000)`, hourFinalizeCutoff); err != nil {
			return err
		}
	}
	const servicePruneCond = `s.ts<? AND s.ts<(SELECT max(l.ts) FROM service_status l WHERE l.collector_id=s.collector_id AND l.name=s.name)`
	if s.hasMatchingRows(ctx, `SELECT EXISTS(SELECT 1 FROM service_status s WHERE `+servicePruneCond+`)`, rawCutoff) {
		if archiving {
			for {
				_, archivedIDs, count, err := s.archiveExpiredBatchWithIDs(ctx, "raw", "service_status", servicePruneCond, []any{rawCutoff}, now, archiveBatchLimit)
				if err != nil {
					return fmt.Errorf("归档 service_status 历史数据失败：%w", err)
				}
				if len(archivedIDs) == 0 || count == 0 {
					break
				}
				wroteArchive = true
				if err := s.deleteArchivedRowIDs(ctx, "service_status", archivedIDs); err != nil {
					return err
				}
				if count < archiveBatchLimit {
					break
				}
			}
		} else {
			if err := s.maintenanceBatches(ctx, `DELETE FROM service_status WHERE rowid IN (SELECT s.rowid FROM service_status s WHERE `+servicePruneCond+` LIMIT 5000)`, rawCutoff); err != nil {
				return err
			}
		}
	}
	for _, table := range []string{"metric_minute", "probe_minute"} {
		source := "r.source_table"
		if table == "probe_minute" {
			source = "'probe_results'"
		}
		where := `r.ts<? AND EXISTS (SELECT 1 FROM rollup_state s WHERE s.source_table=` + source + ` AND s.level='hour' AND s.ts=r.ts/3600000*3600000 AND s.finalized=1)`
		if !s.hasMatchingRows(ctx, `SELECT EXISTS(SELECT 1 FROM `+table+` r WHERE `+where+`)`, minuteCutoff) {
			continue
		}
		if archiving {
			for {
				_, archivedIDs, count, err := s.archiveExpiredBatchWithIDs(ctx, "minute", table, where, []any{minuteCutoff}, now, archiveBatchLimit)
				if err != nil {
					return fmt.Errorf("归档 %s 历史数据失败：%w", table, err)
				}
				if len(archivedIDs) == 0 || count == 0 {
					break
				}
				wroteArchive = true
				if err := s.deleteArchivedRowIDs(ctx, table, archivedIDs); err != nil {
					return err
				}
				if count < archiveBatchLimit {
					break
				}
			}
		} else {
			if err := s.maintenanceBatches(ctx, `DELETE FROM `+table+` WHERE rowid IN (SELECT r.rowid FROM `+table+` r WHERE `+where+` LIMIT 5000)`, minuteCutoff); err != nil {
				return err
			}
		}
	}
	if s.hasMatchingRows(ctx, `SELECT EXISTS(SELECT 1 FROM task_status WHERE ts<?)`, rawCutoff) {
		if archiving {
			for {
				_, archivedIDs, count, err := s.archiveExpiredBatchWithIDs(ctx, "raw", "task_status", `ts<?`, []any{rawCutoff}, now, archiveBatchLimit)
				if err != nil {
					return fmt.Errorf("归档 task_status 历史数据失败：%w", err)
				}
				if len(archivedIDs) == 0 || count == 0 {
					break
				}
				wroteArchive = true
				if err := s.deleteArchivedRowIDs(ctx, "task_status", archivedIDs); err != nil {
					return err
				}
				if count < archiveBatchLimit {
					break
				}
			}
		} else {
			if err := s.maintenanceBatches(ctx, `DELETE FROM task_status WHERE rowid IN (SELECT rowid FROM task_status WHERE ts<? LIMIT 5000)`, rawCutoff); err != nil {
				return err
			}
		}
	}
	for _, table := range []string{"metric_hour", "probe_hour", "status_hour"} {
		if s.hasMatchingRows(ctx, `SELECT EXISTS(SELECT 1 FROM `+table+` WHERE ts<?)`, hourCutoff) {
			if err := s.maintenanceBatches(ctx, "DELETE FROM "+table+" WHERE rowid IN (SELECT rowid FROM "+table+" WHERE ts<? LIMIT 5000)", hourCutoff); err != nil {
				return err
			}
		}
	}
	// Drop minute-level rollup_state rows once metric_minute expired and their containing hour is finalized (saves millions of rows over a year).
	if s.hasMatchingRows(ctx, `SELECT EXISTS(SELECT 1 FROM rollup_state s WHERE s.level='minute' AND s.finalized=1 AND s.ts<? AND EXISTS(SELECT 1 FROM rollup_state h WHERE h.source_table=s.source_table AND h.level='hour' AND h.ts=s.ts/3600000*3600000 AND h.finalized=1) AND NOT EXISTS(SELECT 1 FROM rollup_dirty d WHERE d.source_table=s.source_table AND d.level='minute' AND d.ts=s.ts))`, minuteCutoff) {
		if err := s.maintenanceBatches(ctx, `DELETE FROM rollup_state WHERE rowid IN
(SELECT s.rowid FROM rollup_state s WHERE s.level='minute' AND s.ts<? AND s.finalized=1
AND EXISTS(SELECT 1 FROM rollup_state h WHERE h.source_table=s.source_table AND h.level='hour' AND h.ts=s.ts/3600000*3600000 AND h.finalized=1)
AND NOT EXISTS(SELECT 1 FROM rollup_dirty d WHERE d.source_table=s.source_table AND d.level='minute' AND d.ts=s.ts) LIMIT 5000)`, minuteCutoff); err != nil {
			return err
		}
	}
	if s.hasMatchingRows(ctx, `SELECT EXISTS(SELECT 1 FROM rollup_state s WHERE s.ts<? AND NOT EXISTS(SELECT 1 FROM rollup_dirty d WHERE d.source_table=s.source_table AND d.level=s.level AND d.ts=s.ts))`, hourCutoff) {
		if err := s.maintenanceBatches(ctx, `DELETE FROM rollup_state WHERE rowid IN
(SELECT s.rowid FROM rollup_state s WHERE ts<? AND NOT EXISTS
(SELECT 1 FROM rollup_dirty d WHERE d.source_table=s.source_table AND d.level=s.level AND d.ts=s.ts) LIMIT 5000)`, hourCutoff); err != nil {
			return err
		}
	}
	// Cap lifetime growth of resolved alerts, notification audit logs, ended pauses, and completed operation requests at hourCutoff.
	if s.hasMatchingRows(ctx, `SELECT EXISTS(SELECT 1 FROM notifications n WHERE n.ts<? AND NOT EXISTS(SELECT 1 FROM alerts a WHERE a.id=n.alert_id AND a.state='firing'))`, hourCutoff) {
		if err := s.maintenanceBatches(ctx, `DELETE FROM notifications WHERE rowid IN (SELECT n.rowid FROM notifications n WHERE n.ts<? AND NOT EXISTS(SELECT 1 FROM alerts a WHERE a.id=n.alert_id AND a.state='firing') LIMIT 5000)`, hourCutoff); err != nil {
			return err
		}
	}
	if s.hasMatchingRows(ctx, `SELECT EXISTS(SELECT 1 FROM notification_events n WHERE n.ts<? AND NOT EXISTS(SELECT 1 FROM alerts a WHERE a.id=n.alert_id AND a.state='firing'))`, hourCutoff) {
		if err := s.maintenanceBatches(ctx, `DELETE FROM notification_events WHERE rowid IN (SELECT n.rowid FROM notification_events n WHERE n.ts<? AND NOT EXISTS(SELECT 1 FROM alerts a WHERE a.id=n.alert_id AND a.state='firing') LIMIT 5000)`, hourCutoff); err != nil {
			return err
		}
	}
	if s.hasMatchingRows(ctx, `SELECT EXISTS(SELECT 1 FROM alert_events e WHERE e.ts<? AND NOT EXISTS(SELECT 1 FROM alerts a WHERE a.id=e.alert_id AND a.state='firing'))`, hourCutoff) {
		if err := s.maintenanceBatches(ctx, `DELETE FROM alert_events WHERE rowid IN (SELECT e.rowid FROM alert_events e WHERE e.ts<? AND NOT EXISTS(SELECT 1 FROM alerts a WHERE a.id=e.alert_id AND a.state='firing') LIMIT 5000)`, hourCutoff); err != nil {
			return err
		}
	}
	if s.hasMatchingRows(ctx, `SELECT EXISTS(SELECT 1 FROM alerts WHERE state='resolved' AND started_at<? AND coalesce(resolved_at,started_at)<?)`, hourCutoff, hourCutoff) {
		if err := s.maintenanceBatches(ctx, `DELETE FROM alerts WHERE rowid IN (SELECT rowid FROM alerts WHERE state='resolved' AND started_at<? AND coalesce(resolved_at,started_at)<? LIMIT 5000)`, hourCutoff, hourCutoff); err != nil {
			return err
		}
	}
	if s.hasMatchingRows(ctx, `SELECT EXISTS(SELECT 1 FROM notification_pauses WHERE resumed_at IS NOT NULL AND resumed_at>0 AND resumed_at<?)`, hourCutoff) {
		if err := s.maintenanceBatches(ctx, `DELETE FROM notification_pauses WHERE rowid IN (SELECT rowid FROM notification_pauses WHERE resumed_at IS NOT NULL AND resumed_at>0 AND resumed_at<? LIMIT 5000)`, hourCutoff); err != nil {
			return err
		}
	}
	if s.hasMatchingRows(ctx, `SELECT EXISTS(SELECT 1 FROM alert_groups WHERE flapping=0 AND changed_at<?)`, hourCutoff) {
		if err := s.maintenanceBatches(ctx, `DELETE FROM alert_groups WHERE rowid IN (SELECT rowid FROM alert_groups WHERE flapping=0 AND changed_at<? LIMIT 5000)`, hourCutoff); err != nil {
			return err
		}
	}
	if s.hasMatchingRows(ctx, `SELECT EXISTS(SELECT 1 FROM operation_requests WHERE finished_at>0 AND finished_at<?)`, hourCutoff) {
		if err := s.maintenanceBatches(ctx, `DELETE FROM operation_requests WHERE rowid IN (SELECT rowid FROM operation_requests WHERE finished_at>0 AND finished_at<? LIMIT 5000)`, hourCutoff); err != nil {
			return err
		}
	}
	// Run PRAGMA optimize(0x10002) with analysis_limit=400 on first maintenance so sqlite_stat1 is
	// populated for all analytical/read tables, then periodic PRAGMA optimize every 6 hours.
	s.rollupMu.Lock()
	firstOptimize := s.lastOptimize == 0
	dueOptimize := firstOptimize || now-s.lastOptimize >= int64(sqliteOptimizeInterval/time.Millisecond)
	dueArchiveClean := wroteArchive || s.lastArchiveClean == 0 || s.lastArchiveTTL != policy.Archive || now-s.lastArchiveClean >= int64(archiveCleanInterval/time.Millisecond)
	s.rollupMu.Unlock()
	if dueOptimize {
		_ = s.rawMaintenanceOperation(ctx, func(ctx context.Context, db *sql.DB) error {
			if _, err := db.ExecContext(ctx, "PRAGMA analysis_limit=400"); err != nil {
				return err
			}
			if firstOptimize {
				_, err := db.ExecContext(ctx, "PRAGMA optimize(0x10002)")
				return err
			}
			_, err := db.ExecContext(ctx, "PRAGMA optimize")
			return err
		})
		s.rollupMu.Lock()
		s.lastOptimize = now
		s.rollupMu.Unlock()
	}
	if !dueArchiveClean {
		return nil
	}
	err := s.cleanExpiredArchives(ctx, policy.Archive, now)
	if err == nil {
		s.rollupMu.Lock()
		s.lastArchiveClean = now
		s.lastArchiveTTL = policy.Archive
		s.rollupMu.Unlock()
	}
	return err
}

func (s *Store) effectiveRawCleanupCutoff(ctx context.Context, table string, cutoff int64) (int64, bool, error) {
	var dirty bool
	if err := s.maintenanceView.db.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM rollup_dirty WHERE source_table=? AND level='minute' AND ts<?)`, table, cutoff).Scan(&dirty); err != nil {
		return 0, false, err
	}
	if dirty {
		return 0, true, nil
	}
	var watermark int64
	if err := s.maintenanceView.db.QueryRowContext(ctx, `SELECT coalesce((SELECT raw_complete_from FROM raw_watermarks WHERE table_name=?), 0)`, table).Scan(&watermark); err != nil {
		return 0, false, err
	}
	if watermark > cutoff {
		return watermark, false, nil
	}
	return cutoff, false, nil
}

func (s *Store) cleanRawTable(ctx context.Context, table string, cutoff int64) error {
	return s.cleanRawTableBounded(ctx, table, cutoff, -1, false)
}

func (s *Store) cleanRawTableBounded(ctx context.Context, table string, cutoff, maxRowID int64, skipDelete bool) error {
	// Skip taking the writer lock when the watermark is already at or past cutoff and nothing needs deleting.
	if maxRowID < 0 {
		s.watermarkMu.RLock()
		loaded := s.watermarksLoaded
		wm, known := s.watermarks[table]
		s.watermarkMu.RUnlock()
		if loaded && known && wm >= cutoff {
			if skipDelete || !s.hasMatchingRows(ctx, `SELECT EXISTS(SELECT 1 FROM `+table+` WHERE ts<?)`, wm) {
				return nil
			}
		}
	}
	for {
		var affected int64
		var advanced bool
		if err := s.maintenanceOperationWithPostCommit(ctx, func(ctx context.Context, tx *sql.Tx) error {
			var dirty bool
			if err := tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM rollup_dirty WHERE source_table=? AND level='minute' AND ts<?)`, table, cutoff).Scan(&dirty); err != nil {
				return fmt.Errorf("检查清理前汇总进度失败：%w", err)
			}
			if dirty {
				return nil
			}
			if _, err := tx.ExecContext(ctx, `INSERT INTO raw_watermarks(table_name,raw_complete_from) VALUES(?,?) ON CONFLICT(table_name) DO UPDATE SET raw_complete_from=max(raw_complete_from,excluded.raw_complete_from)`, table, cutoff); err != nil {
				return fmt.Errorf("保存原始数据完整起点失败：%w", err)
			}
			advanced = true
			if skipDelete {
				return nil
			}
			var result sql.Result
			var err error
			if maxRowID >= 0 {
				result, err = tx.ExecContext(ctx, "DELETE FROM "+table+" WHERE rowid IN (SELECT rowid FROM "+table+" WHERE rowid<=? AND ts<(SELECT raw_complete_from FROM raw_watermarks WHERE table_name=?) LIMIT 5000)", maxRowID, table)
			} else {
				result, err = tx.ExecContext(ctx, "DELETE FROM "+table+" WHERE rowid IN (SELECT rowid FROM "+table+" WHERE ts<(SELECT raw_complete_from FROM raw_watermarks WHERE table_name=?) LIMIT 5000)", table)
			}
			if err != nil {
				return fmt.Errorf("清理原始数据分批失败：%w", err)
			}
			affected, err = result.RowsAffected()
			if err != nil {
				return fmt.Errorf("读取原始清理结果失败：%w", err)
			}
			return nil
		}, func() {
			if advanced {
				s.advanceWatermark(table, cutoff)
			}
			if affected > 0 && table == "inventory_snapshots" {
				s.invalidateInventoryCache()
			}
		}); err != nil {
			return err
		}
		if affected == 0 {
			return nil
		}
	}
}
