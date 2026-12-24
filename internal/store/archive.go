// Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor

package store

import (
	"bufio"
	"bytes"
	"compress/gzip"
	"container/heap"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"maps"
	"math"
	"os"
	"path/filepath"
	"slices"
	"sort"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

const (
	archiveFormatVersion   = 1
	archiveDefaultLimit    = 500
	archiveMaxLimit        = 5000
	archiveBatchLimit      = 10000
	archiveOrphanMaxAge    = time.Hour
	defaultMaxArchiveBytes = 512 * 1024 * 1024
	storageCacheTTL        = 30 * time.Second
)

var (
	archiveWriteGen atomic.Uint64
	dbCompactGen    atomic.Uint64
)

// StorageCacheGen returns a monotonic generation counter incremented whenever archive chunks are
// written/removed or SQLite compaction/vacuum runs in this process.
func StorageCacheGen() uint64 {
	return archiveWriteGen.Load() + dbCompactGen.Load()
}

type inflightCall[T any] struct {
	done chan struct{}
	val  T
	err  error
}

type ttlSingleflight[T any] struct {
	valid   bool
	expires int64
	gen     uint64
	val     T
	flight  *inflightCall[T]
}

type archiveListCached struct {
	summary ArchiveSummary
	chunks  []ArchiveChunkMeta
}

func (c *ttlSingleflight[T]) do(ctx context.Context, mu *sync.Mutex, nowMS int64, gen uint64, load func(context.Context) (T, error)) (T, error) {
	for {
		mu.Lock()
		if c.valid && c.gen == gen && nowMS < c.expires {
			val := c.val
			mu.Unlock()
			return val, nil
		}
		if call := c.flight; call != nil {
			mu.Unlock()
			select {
			case <-call.done:
				if call.err != nil {
					var zero T
					return zero, call.err
				}
				return call.val, nil
			case <-ctx.Done():
				var zero T
				return zero, ctx.Err()
			}
		}
		call := &inflightCall[T]{done: make(chan struct{})}
		c.flight = call
		mu.Unlock()

		val, err := load(ctx)

		mu.Lock()
		call.val, call.err = val, err
		if err == nil {
			c.val = val
			c.gen = gen
			c.expires = nowMS + storageCacheTTL.Milliseconds()
			c.valid = true
		}
		c.flight = nil
		close(call.done)
		mu.Unlock()
		return val, err
	}
}

// InvalidateStorageCache drops cached DBStorageStats and ListArchives snapshots on this View.
func (v *View) InvalidateStorageCache() {
	v.storageCacheMu.Lock()
	v.dbStatsCache.valid = false
	v.archiveCache.valid = false
	v.storageCacheMu.Unlock()
}

// ReadArchiveMetaFile parses a verified archive chunk's .meta.json sidecar file.
func ReadArchiveMetaFile(metaPath string) (ArchiveChunkMeta, error) {
	return readChunkMeta(metaPath)
}

// ArchiveRecord preserves one expired online database row losslessly in compressed archives.
type ArchiveRecord struct {
	Table       string         `json:"table"`
	TS          int64          `json:"ts"`
	CollectorID string         `json:"collectorId,omitempty"`
	TargetID    string         `json:"targetId,omitempty"`
	Row         map[string]any `json:"row"`
	rowID       int64
}

// ArchiveChunkMeta describes one verified gzip-compressed archive chunk and its checksums.
type ArchiveChunkMeta struct {
	ID                string         `json:"id"`
	Version           int            `json:"version"`
	Tier              string         `json:"tier"`
	Day               string         `json:"day"`
	File              string         `json:"file"`
	CreatedAt         int64          `json:"createdAt"`
	MinTS             int64          `json:"minTs"`
	MaxTS             int64          `json:"maxTs"`
	RecordCount       int            `json:"recordCount"`
	Tables            map[string]int `json:"tables"`
	UncompressedBytes int64          `json:"uncompressedBytes"`
	CompressedBytes   int64          `json:"compressedBytes"`
	SHA256            string         `json:"sha256"`
	RawSHA256         string         `json:"rawSha256"`
	Verified          bool           `json:"verified"`
}

// ArchiveSummary aggregates totals across all verified archive chunks.
type ArchiveSummary struct {
	ArchiveDir        string         `json:"archiveDir"`
	ChunkCount        int            `json:"chunkCount"`
	TotalRecords      int            `json:"totalRecords"`
	CompressedBytes   int64          `json:"compressedBytes"`
	UncompressedBytes int64          `json:"uncompressedBytes"`
	MinTS             int64          `json:"minTs,omitempty"`
	MaxTS             int64          `json:"maxTs,omitempty"`
	Tables            map[string]int `json:"tables"`
}

// ArchiveExtractQuery filters archived records by time range, table, collector, and target.
type ArchiveExtractQuery struct {
	From        int64    `json:"from"`
	To          int64    `json:"to"`
	Tables      []string `json:"tables,omitempty"`
	CollectorID string   `json:"collectorId,omitempty"`
	TargetID    string   `json:"targetId,omitempty"`
	Limit       int      `json:"limit,omitempty"`
	Offset      int      `json:"offset,omitempty"`
}

// ArchiveExtractResult returns extracted archived records with pagination metadata.
type ArchiveExtractResult struct {
	From          int64           `json:"from"`
	To            int64           `json:"to"`
	Total         int             `json:"total"`
	Returned      int             `json:"returned"`
	Offset        int             `json:"offset"`
	Limit         int             `json:"limit"`
	Truncated     bool            `json:"truncated"`
	ChunksScanned int             `json:"chunksScanned"`
	Records       []ArchiveRecord `json:"records"`
}

// TableStorageStat reports row count and estimated payload bytes for one table in lgmon.db.
type TableStorageStat struct {
	Name         string `json:"name"`
	Rows         int64  `json:"rows"`
	PayloadBytes int64  `json:"payloadBytes"`
}

// DBStorageStats summarizes SQLite page usage and per-table footprint.
type DBStorageStats struct {
	PageCount     int64              `json:"pageCount"`
	FreelistCount int64              `json:"freelistCount"`
	PageSize      int64              `json:"pageSize"`
	FreelistBytes int64              `json:"freelistBytes"`
	Tables        []TableStorageStat `json:"tables"`
}

// ArchivableTables lists the 9 historical tables preserved by compressed archiving.
var ArchivableTables = []string{
	"target_status",
	"probe_results",
	"eventlog_events",
	"service_status",
	"task_status",
	"inventory_changes",
	"collector_events",
	"metric_minute",
	"probe_minute",
}

func IsArchivableTable(name string) bool {
	return slices.Contains(ArchivableTables, name)
}

func (s *Store) ArchiveDir() string {
	return s.archiveDir
}

func (v *View) ArchiveDir() string {
	return filepath.Join(filepath.Dir(v.path), "archives")
}

func safeArchivePath(archiveDir, relFile string) (string, error) {
	if strings.TrimSpace(relFile) == "" || filepath.IsAbs(relFile) {
		return "", fmt.Errorf("归档文件路径非法")
	}
	base, err := filepath.Abs(archiveDir)
	if err != nil {
		return "", err
	}
	joined, err := filepath.Abs(filepath.Join(base, filepath.FromSlash(relFile)))
	if err != nil {
		return "", err
	}
	rel, err := filepath.Rel(base, joined)
	if err != nil || rel == "." || rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) {
		return "", fmt.Errorf("归档文件路径超出归档目录范围")
	}
	return joined, nil
}

// archiveExpiredForTable archives up to archiveBatchLimit expired rows (ordered strictly by rowid ASC
// so deleting WHERE rowid <= maxRowID can never remove an unarchived row), returning the maximum rowid
// safely verified and committed on disk (and -1 if nothing matched).
func (s *Store) archiveExpiredForTable(ctx context.Context, tier, table, whereClause string, args []any, nowMS int64) (maxRowID int64, archived int, err error) {
	maxRowID, _, archived, err = s.archiveExpiredBatchWithIDs(ctx, tier, table, whereClause, args, nowMS, archiveBatchLimit)
	return maxRowID, archived, err
}

func (s *Store) archiveExpiredBatch(ctx context.Context, tier, table, whereClause string, args []any, nowMS int64, limit int) (maxRowID int64, archived int, err error) {
	maxRowID, _, archived, err = s.archiveExpiredBatchWithIDs(ctx, tier, table, whereClause, args, nowMS, limit)
	return maxRowID, archived, err
}

func (s *Store) archiveExpiredBatchWithIDs(ctx context.Context, tier, table, whereClause string, args []any, nowMS int64, limit int) (maxRowID int64, rowIDs []int64, archived int, err error) {
	if s.disableArchive || s.archiveDir == "" {
		return -1, nil, 0, nil
	}
	if limit <= 0 {
		limit = archiveBatchLimit
	}
	tx, err := s.maintenanceView.db.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return -1, nil, 0, fmt.Errorf("打开归档只读快照失败：%w", err)
	}
	// Fast O(log N) existence check via the table's ts index avoids a full-table ORDER BY rowid scan
	// when no rows have expired yet (which is the case on ~59/60 maintenance ticks and for the first
	// 14 days of minute tables).
	if len(args) > 0 && (strings.HasPrefix(whereClause, "ts<?") || strings.HasPrefix(whereClause, "s.ts<?") || strings.HasPrefix(whereClause, "r.ts<?")) {
		var hasExpired bool
		if checkErr := tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM `+table+` WHERE ts<?)`, args[0]).Scan(&hasExpired); checkErr == nil && !hasExpired {
			_ = tx.Rollback()
			return -1, nil, 0, nil
		}
	}
	records, maxID, err := readArchivableRows(ctx, tx, table, whereClause, args, limit)
	// Release the read snapshot before compressing/fsyncing to avoid blocking WAL checkpoints.
	_ = tx.Rollback()
	if err != nil {
		return -1, nil, 0, err
	}
	if len(records) == 0 {
		return -1, nil, 0, nil
	}
	chunks, err := writeVerifiedArchiveChunks(ctx, s.archiveDir, tier, records, nowMS)
	if err != nil {
		return -1, nil, 0, err
	}
	if len(chunks) == 0 {
		return -1, nil, 0, nil
	}
	ids := make([]int64, 0, len(records))
	for _, rec := range records {
		if rec.rowID > 0 {
			ids = append(ids, rec.rowID)
		}
	}
	s.rollupMu.Lock()
	s.lastArchiveAt = nowMS
	s.lastArchivedRecords += len(records)
	s.rollupMu.Unlock()
	return maxID, ids, len(records), nil
}

func readArchivableRows(ctx context.Context, tx *sql.Tx, table, whereClause string, args []any, limit int) ([]ArchiveRecord, int64, error) {
	var records []ArchiveRecord
	var maxRowID int64
	qArgs := append(slices.Clone(args), limit)

	switch table {
	case "target_status":
		rows, err := tx.QueryContext(ctx, `SELECT rowid,collector_id,target_id,ts,state,detail FROM target_status WHERE `+whereClause+` ORDER BY ts ASC, rowid ASC LIMIT ?`, qArgs...)
		if err != nil {
			return nil, 0, fmt.Errorf("读取待归档 target_status 失败：%w", err)
		}
		defer rows.Close()
		for rows.Next() {
			var rowid, ts int64
			var collectorID, targetID, state, detail string
			if err := rows.Scan(&rowid, &collectorID, &targetID, &ts, &state, &detail); err != nil {
				return nil, 0, err
			}
			if rowid > maxRowID {
				maxRowID = rowid
			}
			records = append(records, ArchiveRecord{
				Table: table, TS: ts, CollectorID: collectorID, TargetID: targetID,
				Row: map[string]any{
					"collector_id": collectorID, "target_id": targetID, "ts": ts,
					"state": state, "detail": detail,
				},
				rowID: rowid,
			})
		}
		return records, maxRowID, rows.Err()

	case "probe_results":
		rows, err := tx.QueryContext(ctx, `SELECT rowid,collector_id,target_id,probe,ts,ok,latency_ms,coalesce(error,''),coalesce(type,''),coalesce(message,''),tls_not_after,coalesce(tls_subject,'') FROM probe_results WHERE `+whereClause+` ORDER BY ts ASC, rowid ASC LIMIT ?`, qArgs...)
		if err != nil {
			return nil, 0, fmt.Errorf("读取待归档 probe_results 失败：%w", err)
		}
		defer rows.Close()
		for rows.Next() {
			var rowid, ts, okVal, latency int64
			var collectorID, targetID, probe, errMsg, pType, msg, tlsSubj string
			var tlsNotAfter sql.NullInt64
			if err := rows.Scan(&rowid, &collectorID, &targetID, &probe, &ts, &okVal, &latency, &errMsg, &pType, &msg, &tlsNotAfter, &tlsSubj); err != nil {
				return nil, 0, err
			}
			if rowid > maxRowID {
				maxRowID = rowid
			}
			rowMap := map[string]any{
				"collector_id": collectorID, "target_id": targetID, "probe": probe,
				"ts": ts, "ok": okVal, "latency_ms": latency, "error": errMsg,
				"type": pType, "message": msg, "tls_subject": tlsSubj,
			}
			if tlsNotAfter.Valid {
				rowMap["tls_not_after"] = tlsNotAfter.Int64
			} else {
				rowMap["tls_not_after"] = nil
			}
			records = append(records, ArchiveRecord{
				Table: table, TS: ts, CollectorID: collectorID, TargetID: targetID, Row: rowMap, rowID: rowid,
			})
		}
		return records, maxRowID, rows.Err()

	case "eventlog_events":
		rows, err := tx.QueryContext(ctx, `SELECT rowid,collector_id,channel,record_id,ts,provider,event_id,level,subject,message FROM eventlog_events WHERE `+whereClause+` ORDER BY ts ASC, rowid ASC LIMIT ?`, qArgs...)
		if err != nil {
			return nil, 0, fmt.Errorf("读取待归档 eventlog_events 失败：%w", err)
		}
		type evKey struct {
			collector, channel string
			recordID, ts       int64
		}
		keyIndex := make(map[evKey]int)
		var minEvTS, maxEvTS int64
		for rows.Next() {
			var rowid, recordID, ts, eventID, level int64
			var collectorID, channel, provider, subject, message string
			if err := rows.Scan(&rowid, &collectorID, &channel, &recordID, &ts, &provider, &eventID, &level, &subject, &message); err != nil {
				rows.Close()
				return nil, 0, err
			}
			if rowid > maxRowID {
				maxRowID = rowid
			}
			if len(records) == 0 || ts < minEvTS {
				minEvTS = ts
			}
			if len(records) == 0 || ts > maxEvTS {
				maxEvTS = ts
			}
			keyIndex[evKey{collectorID, channel, recordID, ts}] = len(records)
			records = append(records, ArchiveRecord{
				Table: table, TS: ts, CollectorID: collectorID,
				Row: map[string]any{
					"collector_id": collectorID, "channel": channel, "record_id": recordID,
					"ts": ts, "provider": provider, "event_id": eventID, "level": level,
					"subject": subject, "message": message,
				},
				rowID: rowid,
			})
		}
		if err := rows.Err(); err != nil {
			rows.Close()
			return nil, 0, err
		}
		rows.Close()
		if len(records) > 0 {
			// Single range query eliminates N+1 lookups across eventlog_matches.
			mRows, mErr := tx.QueryContext(ctx, `SELECT collector_id,channel,record_id,ts,kind,name FROM eventlog_matches WHERE ts>=? AND ts<=? ORDER BY kind,name`, minEvTS, maxEvTS)
			if mErr != nil {
				return nil, 0, fmt.Errorf("读取待归档 eventlog_matches 失败：%w", mErr)
			}
			grouped := make(map[int][]map[string]string)
			for mRows.Next() {
				var k evKey
				var kind, name string
				if err := mRows.Scan(&k.collector, &k.channel, &k.recordID, &k.ts, &kind, &name); err != nil {
					mRows.Close()
					return nil, 0, err
				}
				if idx, ok := keyIndex[k]; ok {
					grouped[idx] = append(grouped[idx], map[string]string{"kind": kind, "name": name})
				}
			}
			if err := mRows.Err(); err != nil {
				mRows.Close()
				return nil, 0, err
			}
			mRows.Close()
			for idx, matches := range grouped {
				records[idx].Row["matches"] = matches
			}
		}
		return records, maxRowID, nil

	case "service_status":
		rows, err := tx.QueryContext(ctx, `SELECT s.rowid,s.collector_id,s.name,s.ts,s.state,s.start_type,s.pid,s.detail FROM service_status s WHERE `+whereClause+` ORDER BY s.ts ASC, s.rowid ASC LIMIT ?`, qArgs...)
		if err != nil {
			return nil, 0, fmt.Errorf("读取待归档 service_status 失败：%w", err)
		}
		defer rows.Close()
		for rows.Next() {
			var rowid, ts, pid int64
			var collectorID, name, state, startType, detail string
			if err := rows.Scan(&rowid, &collectorID, &name, &ts, &state, &startType, &pid, &detail); err != nil {
				return nil, 0, err
			}
			if rowid > maxRowID {
				maxRowID = rowid
			}
			records = append(records, ArchiveRecord{
				Table: table, TS: ts, CollectorID: collectorID, TargetID: name,
				Row: map[string]any{
					"collector_id": collectorID, "name": name, "ts": ts,
					"state": state, "start_type": startType, "pid": pid, "detail": detail,
				},
				rowID: rowid,
			})
		}
		return records, maxRowID, rows.Err()

	case "task_status":
		rows, err := tx.QueryContext(ctx, `SELECT rowid,collector_id,target_id,ts,state,detail FROM task_status WHERE `+whereClause+` ORDER BY ts ASC, rowid ASC LIMIT ?`, qArgs...)
		if err != nil {
			return nil, 0, fmt.Errorf("读取待归档 task_status 失败：%w", err)
		}
		defer rows.Close()
		for rows.Next() {
			var rowid, ts int64
			var collectorID, targetID, state, detail string
			if err := rows.Scan(&rowid, &collectorID, &targetID, &ts, &state, &detail); err != nil {
				return nil, 0, err
			}
			if rowid > maxRowID {
				maxRowID = rowid
			}
			records = append(records, ArchiveRecord{
				Table: table, TS: ts, CollectorID: collectorID, TargetID: targetID,
				Row: map[string]any{
					"collector_id": collectorID, "target_id": targetID, "ts": ts,
					"state": state, "detail": detail,
				},
				rowID: rowid,
			})
		}
		return records, maxRowID, rows.Err()

	case "inventory_changes":
		rows, err := tx.QueryContext(ctx, `SELECT rowid,collector_id,kind,scope,seq,ts,id,name,change,old_fingerprint,new_fingerprint FROM inventory_changes WHERE `+whereClause+` ORDER BY ts ASC, rowid ASC LIMIT ?`, qArgs...)
		if err != nil {
			return nil, 0, fmt.Errorf("读取待归档 inventory_changes 失败：%w", err)
		}
		defer rows.Close()
		for rows.Next() {
			var rowid, seq, ts int64
			var collectorID, kind, scope, id, name, change, oldFP, newFP string
			if err := rows.Scan(&rowid, &collectorID, &kind, &scope, &seq, &ts, &id, &name, &change, &oldFP, &newFP); err != nil {
				return nil, 0, err
			}
			if rowid > maxRowID {
				maxRowID = rowid
			}
			records = append(records, ArchiveRecord{
				Table: table, TS: ts, CollectorID: collectorID, TargetID: id,
				Row: map[string]any{
					"collector_id": collectorID, "kind": kind, "scope": scope, "seq": seq,
					"ts": ts, "id": id, "name": name, "change": change,
					"old_fingerprint": oldFP, "new_fingerprint": newFP,
				},
				rowID: rowid,
			})
		}
		return records, maxRowID, rows.Err()

	case "collector_events":
		rows, err := tx.QueryContext(ctx, `SELECT rowid,collector_id,seq,ts,kind,message,gap_from,gap_to,dropped,source_table,first_ts,last_ts FROM collector_events WHERE `+whereClause+` ORDER BY ts ASC, rowid ASC LIMIT ?`, qArgs...)
		if err != nil {
			return nil, 0, fmt.Errorf("读取待归档 collector_events 失败：%w", err)
		}
		defer rows.Close()
		for rows.Next() {
			var rowid, seq, ts, gapFrom, gapTo, dropped, firstTS, lastTS int64
			var collectorID, kind, message, sourceTable string
			if err := rows.Scan(&rowid, &collectorID, &seq, &ts, &kind, &message, &gapFrom, &gapTo, &dropped, &sourceTable, &firstTS, &lastTS); err != nil {
				return nil, 0, err
			}
			if rowid > maxRowID {
				maxRowID = rowid
			}
			records = append(records, ArchiveRecord{
				Table: table, TS: ts, CollectorID: collectorID,
				Row: map[string]any{
					"collector_id": collectorID, "seq": seq, "ts": ts, "kind": kind,
					"message": message, "gap_from": gapFrom, "gap_to": gapTo,
					"dropped": dropped, "source_table": sourceTable,
					"first_ts": firstTS, "last_ts": lastTS,
				},
				rowID: rowid,
			})
		}
		return records, maxRowID, rows.Err()

	case "metric_minute":
		rows, err := tx.QueryContext(ctx, `SELECT r.rowid,r.source_table,r.collector_id,r.target_id,r.name,r.resource,r.probe,r.ts,r.samples,r.sum_value,r.max_value FROM metric_minute r WHERE `+whereClause+` ORDER BY r.ts ASC, r.rowid ASC LIMIT ?`, qArgs...)
		if err != nil {
			return nil, 0, fmt.Errorf("读取待归档 metric_minute 失败：%w", err)
		}
		defer rows.Close()
		for rows.Next() {
			var rowid, ts, samples int64
			var sourceTable, collectorID, targetID, name, resource, probe string
			var sumVal, maxVal float64
			if err := rows.Scan(&rowid, &sourceTable, &collectorID, &targetID, &name, &resource, &probe, &ts, &samples, &sumVal, &maxVal); err != nil {
				return nil, 0, err
			}
			if rowid > maxRowID {
				maxRowID = rowid
			}
			records = append(records, ArchiveRecord{
				Table: table, TS: ts, CollectorID: collectorID, TargetID: targetID,
				Row: map[string]any{
					"source_table": sourceTable, "collector_id": collectorID, "target_id": targetID,
					"name": name, "resource": resource, "probe": probe, "ts": ts,
					"samples": samples, "sum_value": sumVal, "max_value": maxVal,
				},
				rowID: rowid,
			})
		}
		return records, maxRowID, rows.Err()

	case "probe_minute":
		rows, err := tx.QueryContext(ctx, `SELECT r.rowid,r.collector_id,r.target_id,r.probe,r.ts,r.samples,r.successes,r.latency_sum FROM probe_minute r WHERE `+whereClause+` ORDER BY r.ts ASC, r.rowid ASC LIMIT ?`, qArgs...)
		if err != nil {
			return nil, 0, fmt.Errorf("读取待归档 probe_minute 失败：%w", err)
		}
		defer rows.Close()
		for rows.Next() {
			var rowid, ts, samples, successes int64
			var collectorID, targetID, probe string
			var latencySum float64
			if err := rows.Scan(&rowid, &collectorID, &targetID, &probe, &ts, &samples, &successes, &latencySum); err != nil {
				return nil, 0, err
			}
			if rowid > maxRowID {
				maxRowID = rowid
			}
			records = append(records, ArchiveRecord{
				Table: table, TS: ts, CollectorID: collectorID, TargetID: targetID,
				Row: map[string]any{
					"collector_id": collectorID, "target_id": targetID, "probe": probe,
					"ts": ts, "samples": samples, "successes": successes, "latency_sum": latencySum,
				},
				rowID: rowid,
			})
		}
		return records, maxRowID, rows.Err()

	default:
		return nil, 0, fmt.Errorf("不支持归档的表 %s", table)
	}
}

func archiveDayKey(ts int64) string {
	return time.UnixMilli(ts).UTC().Format("2006-01-02")
}

func writeVerifiedArchiveChunks(ctx context.Context, archiveDir, tier string, records []ArchiveRecord, nowMS int64) ([]ArchiveChunkMeta, error) {
	byDay := make(map[string][]ArchiveRecord)
	for _, rec := range records {
		day := archiveDayKey(rec.TS)
		byDay[day] = append(byDay[day], rec)
	}
	days := make([]string, 0, len(byDay))
	for day := range byDay {
		days = append(days, day)
	}
	slices.Sort(days)

	committed := make([]ArchiveChunkMeta, 0, len(days))
	for _, day := range days {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		dayRecords := byDay[day]
		meta, err := writeVerifiedDayChunk(ctx, archiveDir, tier, day, dayRecords, nowMS)
		if err != nil {
			return nil, err
		}
		committed = append(committed, meta)
	}
	if len(committed) > 0 {
		archiveWriteGen.Add(1)
	}
	return committed, nil
}

func writeVerifiedDayChunk(ctx context.Context, archiveDir, tier, day string, records []ArchiveRecord, nowMS int64) (ArchiveChunkMeta, error) {
	dayDir := filepath.Join(archiveDir, day)
	if err := os.MkdirAll(dayDir, 0o700); err != nil {
		return ArchiveChunkMeta{}, fmt.Errorf("创建归档目录失败：%w", err)
	}
	tmpGZ := filepath.Join(dayDir, ".chunk-"+rand.Text()+".jsonl.gz.tmp")
	f, err := os.OpenFile(tmpGZ, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o600)
	if err != nil {
		return ArchiveChunkMeta{}, fmt.Errorf("创建归档临时文件失败：%w", err)
	}
	gzHash := sha256.New()
	cw := &countingWriter{w: io.MultiWriter(f, gzHash)}
	zw, err := gzip.NewWriterLevel(cw, gzip.DefaultCompression)
	if err != nil {
		f.Close()
		_ = os.Remove(tmpGZ)
		return ArchiveChunkMeta{}, err
	}
	rawHash := sha256.New()
	rawCounter := &countingWriter{w: io.MultiWriter(zw, rawHash)}

	var minTS, maxTS int64
	tables := make(map[string]int)
	for i, rec := range records {
		if i&255 == 0 {
			if err := ctx.Err(); err != nil {
				zw.Close()
				f.Close()
				_ = os.Remove(tmpGZ)
				return ArchiveChunkMeta{}, err
			}
		}
		if i == 0 || rec.TS < minTS {
			minTS = rec.TS
		}
		if i == 0 || rec.TS > maxTS {
			maxTS = rec.TS
		}
		tables[rec.Table]++
		line, err := json.Marshal(rec)
		if err != nil {
			zw.Close()
			f.Close()
			_ = os.Remove(tmpGZ)
			return ArchiveChunkMeta{}, fmt.Errorf("编码归档记录失败：%w", err)
		}
		if _, err := rawCounter.Write(line); err != nil {
			zw.Close()
			f.Close()
			_ = os.Remove(tmpGZ)
			return ArchiveChunkMeta{}, fmt.Errorf("压缩归档数据失败：%w", err)
		}
		if _, err := rawCounter.Write([]byte{'\n'}); err != nil {
			zw.Close()
			f.Close()
			_ = os.Remove(tmpGZ)
			return ArchiveChunkMeta{}, fmt.Errorf("压缩归档数据失败：%w", err)
		}
	}
	if err := zw.Close(); err != nil {
		f.Close()
		_ = os.Remove(tmpGZ)
		return ArchiveChunkMeta{}, fmt.Errorf("完成归档压缩失败：%w", err)
	}
	if err := f.Sync(); err != nil {
		f.Close()
		_ = os.Remove(tmpGZ)
		return ArchiveChunkMeta{}, fmt.Errorf("落盘归档文件失败：%w", err)
	}
	if err := f.Close(); err != nil {
		_ = os.Remove(tmpGZ)
		return ArchiveChunkMeta{}, fmt.Errorf("关闭归档文件失败：%w", err)
	}

	rawHex := hex.EncodeToString(rawHash.Sum(nil))
	shortHash := rawHex[:12]
	chunkID := fmt.Sprintf("%s-%d-%d-%s", tier, minTS, maxTS, shortHash)
	fileName := chunkID + ".jsonl.gz"
	gzPath := filepath.Join(dayDir, fileName)
	metaPath := filepath.Join(dayDir, chunkID+".meta.json")

	// Idempotency: reuse an existing verified chunk with identical raw content digest.
	if existing, err := readChunkMeta(metaPath); err == nil && existing.RawSHA256 == rawHex && existing.RecordCount == len(records) {
		if verifyErr := verifyArchiveFileCtx(ctx, gzPath, existing); verifyErr == nil {
			_ = os.Remove(tmpGZ)
			return existing, nil
		}
	}

	meta := ArchiveChunkMeta{
		ID:                chunkID,
		Version:           archiveFormatVersion,
		Tier:              tier,
		Day:               day,
		File:              filepath.ToSlash(filepath.Join(day, fileName)),
		CreatedAt:         nowMS,
		MinTS:             minTS,
		MaxTS:             maxTS,
		RecordCount:       len(records),
		Tables:            tables,
		UncompressedBytes: rawCounter.n,
		CompressedBytes:   cw.n,
		SHA256:            hex.EncodeToString(gzHash.Sum(nil)),
		RawSHA256:         rawHex,
		Verified:          true,
	}

	// Mandatory integrity & round-trip verification before atomic commit and online row deletion.
	if err := verifyArchiveFileCtx(ctx, tmpGZ, meta); err != nil {
		_ = os.Remove(tmpGZ)
		return ArchiveChunkMeta{}, fmt.Errorf("归档写入校验失败（已保留在线数据）：%w", err)
	}

	if err := os.Rename(tmpGZ, gzPath); err != nil {
		_ = os.Remove(tmpGZ)
		return ArchiveChunkMeta{}, fmt.Errorf("提交归档数据文件失败：%w", err)
	}
	if err := writeMetaAtomically(metaPath, meta); err != nil {
		_ = os.Remove(gzPath)
		return ArchiveChunkMeta{}, err
	}
	return meta, nil
}

type countingWriter struct {
	w io.Writer
	n int64
}

func (c *countingWriter) Write(p []byte) (int, error) {
	n, err := c.w.Write(p)
	c.n += int64(n)
	return n, err
}

func writeMetaAtomically(metaPath string, meta ArchiveChunkMeta) error {
	payload, err := json.MarshalIndent(meta, "", "  ")
	if err != nil {
		return fmt.Errorf("编码归档元数据失败：%w", err)
	}
	tmp := metaPath + ".tmp"
	f, err := os.OpenFile(tmp, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o600)
	if err != nil {
		return fmt.Errorf("写入归档元数据失败：%w", err)
	}
	if _, err := f.Write(append(payload, '\n')); err != nil {
		f.Close()
		_ = os.Remove(tmp)
		return fmt.Errorf("写入归档元数据失败：%w", err)
	}
	if err := f.Sync(); err != nil {
		f.Close()
		_ = os.Remove(tmp)
		return fmt.Errorf("落盘归档元数据失败：%w", err)
	}
	if err := f.Close(); err != nil {
		_ = os.Remove(tmp)
		return fmt.Errorf("关闭归档元数据失败：%w", err)
	}
	if err := os.Rename(tmp, metaPath); err != nil {
		_ = os.Remove(tmp)
		return fmt.Errorf("提交归档元数据失败：%w", err)
	}
	return nil
}

func verifyArchiveFile(gzPath string, meta ArchiveChunkMeta) error {
	return verifyArchiveFileCtx(context.Background(), gzPath, meta)
}

func verifyArchiveFileCtx(ctx context.Context, gzPath string, meta ArchiveChunkMeta) error {
	f, err := os.Open(gzPath)
	if err != nil {
		return err
	}
	defer f.Close()

	gzHash := sha256.New()
	zr, err := gzip.NewReader(io.TeeReader(f, gzHash))
	if err != nil {
		return fmt.Errorf("读取 gzip 流失败：%w", err)
	}
	defer zr.Close()

	rawHash := sha256.New()
	scanner := bufio.NewScanner(io.TeeReader(zr, rawHash))
	scanner.Buffer(make([]byte, 64*1024), 16*1024*1024)

	count := 0
	tables := make(map[string]int)
	var header struct {
		Table string `json:"table"`
	}
	for scanner.Scan() {
		if count&511 == 0 {
			if err := ctx.Err(); err != nil {
				return err
			}
		}
		line := bytes.TrimSpace(scanner.Bytes())
		if len(line) == 0 {
			continue
		}
		header.Table = ""
		if json.Unmarshal(line, &header) != nil {
			return fmt.Errorf("解析第 %d 条归档记录失败", count+1)
		}
		if header.Table == "" {
			return fmt.Errorf("第 %d 条归档记录缺少表名", count+1)
		}
		tables[header.Table]++
		count++
	}
	if err := scanner.Err(); err != nil {
		return fmt.Errorf("扫描归档流失败：%w", err)
	}
	if err := zr.Close(); err != nil {
		return fmt.Errorf("校验 gzip 尾帧失败：%w", err)
	}
	// Drain any trailing bytes so gzHash reflects the entire file.
	if _, err := io.Copy(gzHash, f); err != nil {
		return err
	}
	if gotGZ := hex.EncodeToString(gzHash.Sum(nil)); meta.SHA256 != "" && gotGZ != meta.SHA256 {
		return fmt.Errorf("归档压缩校验和不匹配")
	}
	if gotRaw := hex.EncodeToString(rawHash.Sum(nil)); meta.RawSHA256 != "" && gotRaw != meta.RawSHA256 {
		return fmt.Errorf("归档原始校验和不匹配")
	}
	if count != meta.RecordCount {
		return fmt.Errorf("归档记录数不匹配（期望 %d，实际 %d）", meta.RecordCount, count)
	}
	for table, want := range meta.Tables {
		if tables[table] != want {
			return fmt.Errorf("表 %s 归档记录数不匹配（期望 %d，实际 %d）", table, want, tables[table])
		}
	}
	return nil
}

func readChunkMeta(metaPath string) (ArchiveChunkMeta, error) {
	data, err := os.ReadFile(metaPath)
	if err != nil {
		return ArchiveChunkMeta{}, err
	}
	var meta ArchiveChunkMeta
	if err := json.Unmarshal(data, &meta); err != nil {
		return ArchiveChunkMeta{}, err
	}
	return meta, nil
}

// VerifyArchiveChunk verifies the compressed checksum, uncompressed checksum, and JSONL record counts of a chunk.
func (v *View) VerifyArchiveChunk(ctx context.Context, chunkID string) error {
	return verifyArchiveChunkInDir(ctx, v.ArchiveDir(), chunkID)
}

func verifyArchiveChunkInDir(ctx context.Context, archiveDir, chunkID string) error {
	if chunkID == "" {
		return fmt.Errorf("归档块 ID 不能为空")
	}
	_, chunks, err := listArchivesInDir(ctx, archiveDir, 0, 0, "")
	if err != nil {
		return err
	}
	for _, chunk := range chunks {
		if chunk.ID == chunkID {
			gzPath, err := safeArchivePath(archiveDir, chunk.File)
			if err != nil {
				return err
			}
			return verifyArchiveFileCtx(ctx, gzPath, chunk)
		}
	}
	return fmt.Errorf("未找到归档块 %s", chunkID)
}

func (s *Store) cleanExpiredArchives(ctx context.Context, archiveTTL time.Duration, nowMS int64) error {
	if s.disableArchive || s.archiveDir == "" || archiveTTL <= 0 {
		return nil
	}
	cutoff := nowMS - archiveTTL.Milliseconds()
	entries, err := os.ReadDir(s.archiveDir)
	if err != nil {
		if os.IsNotExist(err) {
			return nil
		}
		return err
	}
	type keptChunk struct {
		day      string
		id       string
		maxTS    int64
		size     int64
		dayDir   string
		gzPath   string
		metaPath string
	}
	var kept []keptChunk
	var totalBytes int64
	var removedAny bool
	newestDay := ""
	for _, dayEntry := range entries {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		if !dayEntry.IsDir() {
			continue
		}
		dayDir := filepath.Join(s.archiveDir, dayEntry.Name())
		files, err := os.ReadDir(dayDir)
		if err != nil {
			continue
		}
		referenced := make(map[string]bool)
		for _, f := range files {
			if f.IsDir() || !strings.HasSuffix(f.Name(), ".meta.json") {
				continue
			}
			metaPath := filepath.Join(dayDir, f.Name())
			meta, err := readChunkMeta(metaPath)
			if err != nil {
				continue
			}
			gzPath, pathErr := safeArchivePath(s.archiveDir, meta.File)
			if meta.MaxTS < cutoff {
				if pathErr == nil {
					_ = os.Remove(gzPath)
				}
				_ = os.Remove(metaPath)
				removedAny = true
			} else if pathErr == nil {
				cleanGZ := filepath.Clean(gzPath)
				referenced[cleanGZ] = true
				size := meta.CompressedBytes
				if size <= 0 {
					if info, statErr := os.Stat(cleanGZ); statErr == nil {
						size = info.Size()
					}
				}
				kept = append(kept, keptChunk{
					day:      dayEntry.Name(),
					id:       meta.ID,
					maxTS:    meta.MaxTS,
					size:     size,
					dayDir:   dayDir,
					gzPath:   cleanGZ,
					metaPath: metaPath,
				})
				totalBytes += size
				if dayEntry.Name() > newestDay {
					newestDay = dayEntry.Name()
				}
			}
		}
		// Clean orphan .jsonl.gz and interrupted .tmp files left behind by crashed commits (only after 1 hour).
		orphanBefore := time.UnixMilli(nowMS).Add(-archiveOrphanMaxAge)
		for _, f := range files {
			if f.IsDir() {
				continue
			}
			name := f.Name()
			isGZ := strings.HasSuffix(name, ".jsonl.gz")
			isTmp := strings.HasSuffix(name, ".jsonl.gz.tmp") || strings.HasSuffix(name, ".meta.json.tmp")
			if !isGZ && !isTmp {
				continue
			}
			full, err := filepath.Abs(filepath.Join(dayDir, name))
			if err != nil || (isGZ && referenced[filepath.Clean(full)]) {
				continue
			}
			if info, statErr := f.Info(); statErr == nil && info.ModTime().Before(orphanBefore) {
				_ = os.Remove(full)
			}
		}
		if remaining, err := os.ReadDir(dayDir); err == nil && len(remaining) == 0 {
			_ = os.Remove(dayDir)
		}
	}

	// Enforce a total compressed archive disk budget by evicting oldest historical chunks first,
	// always preserving the most recent archive day so fresh archives are not immediately dropped.
	budget := s.maxArchiveBytes
	if budget > 0 && totalBytes > budget && len(kept) > 1 {
		sort.Slice(kept, func(i, j int) bool {
			if kept[i].maxTS != kept[j].maxTS {
				return kept[i].maxTS < kept[j].maxTS
			}
			if kept[i].day != kept[j].day {
				return kept[i].day < kept[j].day
			}
			return kept[i].id < kept[j].id
		})
		var evicted int
		var freed int64
		touchedDirs := make(map[string]bool)
		for _, chunk := range kept {
			if totalBytes <= budget || ctx.Err() != nil {
				break
			}
			if chunk.day == newestDay {
				continue
			}
			_ = os.Remove(chunk.gzPath)
			_ = os.Remove(chunk.metaPath)
			totalBytes -= chunk.size
			freed += chunk.size
			evicted++
			touchedDirs[chunk.dayDir] = true
		}
		for dir := range touchedDirs {
			if remaining, err := os.ReadDir(dir); err == nil && len(remaining) == 0 {
				_ = os.Remove(dir)
			}
		}
		if evicted > 0 {
			removedAny = true
			s.logger.Info("Pruned oldest archive chunks to stay within disk budget", "evictedChunks", evicted, "freedBytes", freed, "remainingBytes", totalBytes, "budgetBytes", budget)
		}
	}
	if removedAny {
		archiveWriteGen.Add(1)
	}
	return nil
}

func cloneArchiveSummary(src ArchiveSummary) ArchiveSummary {
	out := src
	out.Tables = make(map[string]int, len(src.Tables))
	maps.Copy(out.Tables, src.Tables)
	return out
}

func cloneArchiveChunks(src []ArchiveChunkMeta) []ArchiveChunkMeta {
	out := make([]ArchiveChunkMeta, len(src))
	for i, c := range src {
		c.Tables = maps.Clone(c.Tables)
		out[i] = c
	}
	return out
}

// ListArchives lists verified archive metadata and overall archive summary, optionally filtered.
// Results are backed by a 30s TTL + singleflight cache on View, automatically invalidated on archive writes.
func (v *View) ListArchives(ctx context.Context, from, to int64, table string) (ArchiveSummary, []ArchiveChunkMeta, error) {
	dir := v.ArchiveDir()
	cached, err := v.archiveCache.do(ctx, &v.storageCacheMu, v.now().UnixMilli(), archiveWriteGen.Load(), func(ctx context.Context) (archiveListCached, error) {
		summary, chunks, err := listArchivesInDir(ctx, dir, 0, 0, "")
		if err != nil {
			return archiveListCached{}, err
		}
		return archiveListCached{summary: summary, chunks: chunks}, nil
	})
	if err != nil {
		return ArchiveSummary{ArchiveDir: dir, Tables: map[string]int{}}, nil, err
	}
	if from == 0 && to == 0 && table == "" {
		return cloneArchiveSummary(cached.summary), cloneArchiveChunks(cached.chunks), nil
	}
	summary := ArchiveSummary{ArchiveDir: dir, Tables: map[string]int{}}
	chunks := make([]ArchiveChunkMeta, 0)
	for _, meta := range cached.chunks {
		if from > 0 && meta.MaxTS < from {
			continue
		}
		if to > 0 && meta.MinTS > to {
			continue
		}
		if table != "" && meta.Tables[table] == 0 {
			continue
		}
		metaCopy := meta
		metaCopy.Tables = maps.Clone(meta.Tables)
		chunks = append(chunks, metaCopy)
		summary.ChunkCount++
		summary.TotalRecords += meta.RecordCount
		summary.CompressedBytes += meta.CompressedBytes
		summary.UncompressedBytes += meta.UncompressedBytes
		if summary.MinTS == 0 || meta.MinTS < summary.MinTS {
			summary.MinTS = meta.MinTS
		}
		if meta.MaxTS > summary.MaxTS {
			summary.MaxTS = meta.MaxTS
		}
		for t, cnt := range meta.Tables {
			summary.Tables[t] += cnt
		}
	}
	return summary, chunks, nil
}

func listArchivesInDir(ctx context.Context, archiveDir string, from, to int64, table string) (ArchiveSummary, []ArchiveChunkMeta, error) {
	summary := ArchiveSummary{
		ArchiveDir: archiveDir,
		Tables:     map[string]int{},
	}
	chunks := []ArchiveChunkMeta{}
	if archiveDir == "" {
		return summary, chunks, nil
	}
	if _, err := os.Stat(archiveDir); os.IsNotExist(err) {
		return summary, chunks, nil
	}
	err := filepath.WalkDir(archiveDir, func(path string, entry fs.DirEntry, walkErr error) error {
		if walkErr != nil {
			return walkErr
		}
		if ctx.Err() != nil {
			return ctx.Err()
		}
		if entry.IsDir() || !strings.HasSuffix(entry.Name(), ".meta.json") {
			return nil
		}
		meta, err := readChunkMeta(path)
		if err != nil {
			return nil
		}
		if from > 0 && meta.MaxTS < from {
			return nil
		}
		if to > 0 && meta.MinTS > to {
			return nil
		}
		if table != "" && meta.Tables[table] == 0 {
			return nil
		}
		chunks = append(chunks, meta)
		summary.ChunkCount++
		summary.TotalRecords += meta.RecordCount
		summary.CompressedBytes += meta.CompressedBytes
		summary.UncompressedBytes += meta.UncompressedBytes
		if summary.MinTS == 0 || meta.MinTS < summary.MinTS {
			summary.MinTS = meta.MinTS
		}
		if meta.MaxTS > summary.MaxTS {
			summary.MaxTS = meta.MaxTS
		}
		for t, cnt := range meta.Tables {
			summary.Tables[t] += cnt
		}
		return nil
	})
	if err != nil {
		return summary, nil, fmt.Errorf("扫描归档索引失败：%w", err)
	}
	sort.Slice(chunks, func(i, j int) bool {
		if chunks[i].MinTS != chunks[j].MinTS {
			return chunks[i].MinTS > chunks[j].MinTS
		}
		return chunks[i].ID > chunks[j].ID
	})
	return summary, chunks, nil
}

// ExtractArchive extracts archived records matching the time range, tables, collector, and target.
func (v *View) ExtractArchive(ctx context.Context, q ArchiveExtractQuery) (ArchiveExtractResult, error) {
	return extractArchiveFromDir(ctx, v.ArchiveDir(), q)
}

var errArchiveEarlyStop = errors.New("archive early stop")

func archiveRecordLess(a, b ArchiveRecord) bool {
	if a.TS != b.TS {
		return a.TS < b.TS
	}
	if a.Table != b.Table {
		return a.Table < b.Table
	}
	if a.CollectorID != b.CollectorID {
		return a.CollectorID < b.CollectorID
	}
	return a.TargetID < b.TargetID
}

type archiveHeapItem struct {
	rec    ArchiveRecord
	key    [32]byte
	hasKey bool
}

// archiveMaxHeap maintains the smallest K records by keeping the largest of the K at index 0.
type archiveMaxHeap []archiveHeapItem

func (h archiveMaxHeap) Len() int           { return len(h) }
func (h archiveMaxHeap) Less(i, j int) bool { return archiveRecordLess(h[j].rec, h[i].rec) }
func (h archiveMaxHeap) Swap(i, j int)      { h[i], h[j] = h[j], h[i] }
func (h *archiveMaxHeap) Push(x any)        { *h = append(*h, x.(archiveHeapItem)) }
func (h *archiveMaxHeap) Pop() any {
	old := *h
	n := len(old)
	item := old[n-1]
	*h = old[:n-1]
	return item
}

type archiveExtractStats struct {
	hashesComputed int
	maxSeenKeys    int
}

// computeChunkOverlaps marks chunks whose [MinTS, MaxTS] range overlaps any other chunk in a
// MinTS-sorted slice. Disjoint chunks contain distinct SQLite rows and need no cross-chunk dedup.
func computeChunkOverlaps(chunks []ArchiveChunkMeta) []bool {
	overlaps := make([]bool, len(chunks))
	if len(chunks) <= 1 {
		return overlaps
	}
	endOf := func(c ArchiveChunkMeta) int64 {
		if c.MaxTS < c.MinTS {
			return c.MinTS
		}
		return c.MaxTS
	}
	maxPrevEnd := endOf(chunks[0])
	maxPrevIdx := 0
	if chunks[0].MaxTS < chunks[0].MinTS {
		overlaps[0] = true
	}
	for i := 1; i < len(chunks); i++ {
		if chunks[i].MaxTS < chunks[i].MinTS {
			overlaps[i] = true
		}
		if chunks[i].MinTS <= maxPrevEnd {
			overlaps[i] = true
			overlaps[maxPrevIdx] = true
		}
		if end := endOf(chunks[i]); end > maxPrevEnd {
			maxPrevEnd = end
			maxPrevIdx = i
		}
	}
	return overlaps
}

func extractArchiveFromDir(ctx context.Context, archiveDir string, q ArchiveExtractQuery) (ArchiveExtractResult, error) {
	return extractArchiveFromDirTracked(ctx, archiveDir, q, nil)
}

func extractArchiveFromDirTracked(ctx context.Context, archiveDir string, q ArchiveExtractQuery, stats *archiveExtractStats) (ArchiveExtractResult, error) {
	if q.From < 0 || (q.To > 0 && q.To < q.From) {
		return ArchiveExtractResult{}, fmt.Errorf("提取时间范围无效：from 不能晚于 to")
	}
	limit := q.Limit
	if limit <= 0 {
		limit = archiveDefaultLimit
	}
	if limit > archiveMaxLimit {
		limit = archiveMaxLimit
	}
	offset := max(0, q.Offset)
	keepCap := offset + limit

	tableFilter := make(map[string]bool, len(q.Tables))
	for _, t := range q.Tables {
		trimmed := strings.TrimSpace(t)
		if trimmed == "" {
			continue
		}
		if !IsArchivableTable(trimmed) {
			return ArchiveExtractResult{}, fmt.Errorf("不支持按需提取的表 %q", trimmed)
		}
		tableFilter[trimmed] = true
	}

	_, chunks, err := listArchivesInDir(ctx, archiveDir, q.From, q.To, "")
	if err != nil {
		return ArchiveExtractResult{}, err
	}
	filtered := chunks
	if len(tableFilter) > 0 {
		filtered = make([]ArchiveChunkMeta, 0, len(chunks))
		for _, chunk := range chunks {
			for t := range tableFilter {
				if chunk.Tables[t] > 0 {
					filtered = append(filtered, chunk)
					break
				}
			}
		}
	}
	// Process chunks chronologically (MinTS ASC) so a bounded top-K max-heap can exit early once
	// remaining chunks start strictly after the K-th smallest timestamp.
	sort.Slice(filtered, func(i, j int) bool {
		if filtered[i].MinTS != filtered[j].MinTS {
			return filtered[i].MinTS < filtered[j].MinTS
		}
		if filtered[i].MaxTS != filtered[j].MaxTS {
			return filtered[i].MaxTS < filtered[j].MaxTS
		}
		return filtered[i].ID < filtered[j].ID
	})
	chunkOverlaps := computeChunkOverlaps(filtered)

	topK := make(archiveMaxHeap, 0, min(keepCap, 1024))
	var seenKeys map[[32]byte]struct{}
	totalMatched := 0
	scanned := 0

	for i, chunk := range filtered {
		if ctx.Err() != nil {
			return ArchiveExtractResult{}, ctx.Err()
		}
		if len(topK) == keepCap && totalMatched > keepCap && chunk.MinTS > topK[0].rec.TS {
			break
		}
		scanned++
		gzPath, pathErr := safeArchivePath(archiveDir, chunk.File)
		if pathErr != nil {
			return ArchiveExtractResult{}, pathErr
		}
		needsDedup := chunkOverlaps[i]
		readErr := readArchiveChunkRecords(ctx, gzPath, func(rec ArchiveRecord, rawLine []byte) error {
			if q.From > 0 && rec.TS < q.From {
				return nil
			}
			if q.To > 0 && rec.TS > q.To {
				return nil
			}
			if len(tableFilter) > 0 && !tableFilter[rec.Table] {
				return nil
			}
			if q.CollectorID != "" && rec.CollectorID != q.CollectorID {
				return nil
			}
			if q.TargetID != "" && rec.TargetID != q.TargetID {
				return nil
			}
			if !needsDedup {
				totalMatched++
				if len(topK) < keepCap {
					heap.Push(&topK, archiveHeapItem{rec: rec})
				} else if archiveRecordLess(rec, topK[0].rec) {
					if topK[0].hasKey {
						delete(seenKeys, topK[0].key)
					}
					topK[0] = archiveHeapItem{rec: rec}
					heap.Fix(&topK, 0)
				}
				if len(topK) == keepCap && totalMatched > keepCap && chunk.MinTS > topK[0].rec.TS {
					return errArchiveEarlyStop
				}
				return nil
			}
			// Overlapping chunk: once topK is full and Truncated is already true, rejected records
			// cannot enter topK so we skip hashing and seenKeys insertion, bounding RAM to O(keepCap).
			if len(topK) == keepCap && totalMatched > keepCap && !archiveRecordLess(rec, topK[0].rec) {
				totalMatched++
				if chunk.MinTS > topK[0].rec.TS {
					return errArchiveEarlyStop
				}
				return nil
			}
			dedupKey := sha256.Sum256(rawLine)
			if stats != nil {
				stats.hashesComputed++
			}
			if seenKeys == nil {
				seenKeys = make(map[[32]byte]struct{}, min(keepCap, 1024))
			}
			if _, exists := seenKeys[dedupKey]; exists {
				return nil
			}
			totalMatched++
			if len(topK) < keepCap {
				seenKeys[dedupKey] = struct{}{}
				heap.Push(&topK, archiveHeapItem{rec: rec, key: dedupKey, hasKey: true})
			} else if archiveRecordLess(rec, topK[0].rec) {
				if topK[0].hasKey {
					delete(seenKeys, topK[0].key)
				}
				seenKeys[dedupKey] = struct{}{}
				topK[0] = archiveHeapItem{rec: rec, key: dedupKey, hasKey: true}
				heap.Fix(&topK, 0)
			}
			if stats != nil && len(seenKeys) > stats.maxSeenKeys {
				stats.maxSeenKeys = len(seenKeys)
			}
			if len(topK) == keepCap && totalMatched > keepCap && chunk.MinTS > topK[0].rec.TS {
				return errArchiveEarlyStop
			}
			return nil
		})
		if errors.Is(readErr, errArchiveEarlyStop) {
			break
		}
		if readErr != nil {
			return ArchiveExtractResult{}, readErr
		}
	}

	ordered := make([]ArchiveRecord, len(topK))
	for i, item := range topK {
		ordered[i] = item.rec
	}
	sort.Slice(ordered, func(i, j int) bool {
		return archiveRecordLess(ordered[i], ordered[j])
	})

	start := min(len(ordered), offset)
	end := min(len(ordered), offset+limit)
	page := ordered[start:end]
	return ArchiveExtractResult{
		From:          q.From,
		To:            q.To,
		Total:         totalMatched,
		Returned:      len(page),
		Offset:        offset,
		Limit:         limit,
		Truncated:     totalMatched > offset+limit,
		ChunksScanned: scanned,
		Records:       page,
	}, nil
}

func readArchiveChunkRecords(ctx context.Context, gzPath string, visit func(ArchiveRecord, []byte) error) error {
	f, err := os.Open(gzPath)
	if err != nil {
		return fmt.Errorf("打开归档文件失败：%w", err)
	}
	defer f.Close()
	zr, err := gzip.NewReader(f)
	if err != nil {
		return fmt.Errorf("解压归档文件失败：%w", err)
	}
	defer zr.Close()
	scanner := bufio.NewScanner(zr)
	scanner.Buffer(make([]byte, 64*1024), 16*1024*1024)
	for scanner.Scan() {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		line := bytes.TrimSpace(scanner.Bytes())
		if len(line) == 0 {
			continue
		}
		var rec ArchiveRecord
		if err := json.Unmarshal(line, &rec); err != nil {
			return fmt.Errorf("解析归档记录失败：%w", err)
		}
		if err := visit(rec, line); err != nil {
			return err
		}
	}
	return scanner.Err()
}

// DBStorageStats reports SQLite page statistics and per-table row/payload breakdown.
// Uses a 30s TTL + singleflight cache on View and covering-index COUNT(*) with bounded sampling
// for blob-heavy tables instead of full-table payload scans.
func (v *View) DBStorageStats(ctx context.Context) (DBStorageStats, error) {
	stats, err := v.dbStatsCache.do(ctx, &v.storageCacheMu, v.now().UnixMilli(), dbCompactGen.Load(), v.computeDBStorageStats)
	if err != nil {
		return DBStorageStats{}, err
	}
	stats.Tables = slices.Clone(stats.Tables)
	return stats, nil
}

func (v *View) computeDBStorageStats(ctx context.Context) (DBStorageStats, error) {
	var stats DBStorageStats
	if err := v.db.QueryRowContext(ctx, `SELECT (SELECT page_count FROM pragma_page_count()), (SELECT freelist_count FROM pragma_freelist_count()), (SELECT page_size FROM pragma_page_size())`).Scan(&stats.PageCount, &stats.FreelistCount, &stats.PageSize); err != nil {
		return stats, fmt.Errorf("读取数据库页统计失败：%w", err)
	}
	stats.FreelistBytes = stats.FreelistCount * stats.PageSize

	tableSpecs := []struct {
		name       string
		fixedBytes int64
		expr       string
	}{
		{name: "metric_minute", fixedBytes: 64},
		{name: "metric_hour", fixedBytes: 64},
		{name: "network_metrics", fixedBytes: 48},
		{name: "disk_metrics", fixedBytes: 48},
		{name: "process_samples", fixedBytes: 48},
		{name: "system_metrics", expr: "48 + COALESCE(LENGTH(detail), 0)"},
		{name: "target_status", expr: "40 + COALESCE(LENGTH(detail), 0)"},
		{name: "probe_results", expr: "48 + COALESCE(LENGTH(error), 0) + COALESCE(LENGTH(message), 0) + COALESCE(LENGTH(tls_subject), 0)"},
		{name: "probe_minute", fixedBytes: 48},
		{name: "probe_hour", fixedBytes: 48},
		{name: "inventory_snapshots", expr: "48 + COALESCE(LENGTH(entries), 0)"},
		{name: "inventory_changes", fixedBytes: 96},
		{name: "service_status", expr: "48 + COALESCE(LENGTH(detail), 0)"},
		{name: "task_status", expr: "40 + COALESCE(LENGTH(detail), 0)"},
		{name: "eventlog_events", expr: "64 + COALESCE(LENGTH(message), 0)"},
		{name: "collector_events", expr: "48 + COALESCE(LENGTH(message), 0)"},
		{name: "script_metrics", fixedBytes: 48},
		{name: "alerts", expr: "64 + COALESCE(LENGTH(summary), 0)"},
		{name: "job_events", expr: "64 + COALESCE(LENGTH(CAST(body AS BLOB)), 0)"},
	}
	const sampleRows = 200
	for _, spec := range tableSpecs {
		if ctx.Err() != nil {
			return stats, ctx.Err()
		}
		var rows int64
		if err := v.db.QueryRowContext(ctx, `SELECT COUNT(*) FROM `+spec.name).Scan(&rows); err != nil {
			continue
		}
		if rows == 0 {
			continue
		}
		var payload int64
		if spec.fixedBytes > 0 {
			payload = rows * spec.fixedBytes
		} else if rows <= sampleRows {
			if err := v.db.QueryRowContext(ctx, `SELECT COALESCE(SUM(`+spec.expr+`), 0) FROM `+spec.name).Scan(&payload); err != nil {
				continue
			}
		} else {
			var avg float64
			if err := v.db.QueryRowContext(ctx, fmt.Sprintf(`SELECT COALESCE(AVG(v), 0) FROM (SELECT (%s) AS v FROM %s LIMIT %d)`, spec.expr, spec.name, sampleRows)).Scan(&avg); err != nil {
				continue
			}
			payload = int64(math.Round(avg * float64(rows)))
		}
		stats.Tables = append(stats.Tables, TableStorageStat{
			Name:         spec.name,
			Rows:         rows,
			PayloadBytes: payload,
		})
	}
	sort.Slice(stats.Tables, func(i, j int) bool {
		if stats.Tables[i].PayloadBytes != stats.Tables[j].PayloadBytes {
			return stats.Tables[i].PayloadBytes > stats.Tables[j].PayloadBytes
		}
		return stats.Tables[i].Rows > stats.Tables[j].Rows
	})
	if len(stats.Tables) > 10 {
		stats.Tables = stats.Tables[:10]
	}
	return stats, nil
}
