// Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor

package store

import (
	"context"
	"database/sql"
	"fmt"
	"os"
	"time"
)

// checkpointInterval is how often the write-ahead log is copied back into the database file.
//
// SQLite does this by itself at the end of a commit once the log passes 1000 pages, and the commit does not
// return until the copy and its disk flush are done. On a spinning disk that took ten seconds and more, and the
// writer held its only connection the whole time, so sample batches, maintenance and anything else waiting on that
// connection stalled with it. The writer now never checkpoints; this loop does it on a connection of its own, in
// PASSIVE mode, which neither waits for nor blocks readers and the writer.
const checkpointInterval = 15 * time.Second

func openCheckpointer(ctx context.Context, uri string) (*sql.DB, error) {
	db, err := sql.Open("sqlite", uri)
	if err != nil {
		return nil, fmt.Errorf("打开数据库检查点连接失败：%w", err)
	}
	db.SetMaxOpenConns(1)
	db.SetMaxIdleConns(1)
	if err := db.PingContext(ctx); err != nil {
		db.Close()
		return nil, fmt.Errorf("连接数据库检查点失败：%w", err)
	}
	return db, nil
}

// walTruncatePages is the size (~16 MiB at 4 KiB pages) at which a checkpoint also truncates
// the WAL file so an idle disk never stays pinned to a multi-hundred-megabyte log.
const (
	walTruncatePages       = 4096
	walTruncateBytes int64 = walTruncatePages * 4096
)

func (s *Store) walFileSize() int64 {
	if s.path == "" {
		return 0
	}
	info, err := os.Stat(s.path + "-wal")
	if err != nil || info.IsDir() {
		return 0
	}
	return info.Size()
}

func (s *Store) dbFilesSize() int64 {
	if s.path == "" {
		return 0
	}
	var total int64
	for _, suffix := range []string{"", "-wal", "-shm"} {
		if info, err := os.Stat(s.path + suffix); err == nil && !info.IsDir() {
			total += info.Size()
		}
	}
	return total
}

func (s *Store) checkpointAndTruncateIfOversized(ctx context.Context) {
	busy, logPages, copied, err := s.checkpointStats(ctx, "PASSIVE")
	if err != nil {
		s.logger.Warn("Database checkpoint failed; retrying later", "error", err)
		return
	}
	// SQLite PASSIVE checkpoints wrap logical logPages back to 1 without shrinking the physical -wal file,
	// so check on-disk WAL bytes in addition to logical frame count.
	walBefore := s.walFileSize()
	if logPages < walTruncatePages && walBefore < walTruncateBytes {
		return
	}
	if busy == 0 && (logPages == 0 || copied == logPages) {
		if _, _, _, err := s.checkpointStats(ctx, "TRUNCATE"); err != nil {
			s.logger.Warn("Database WAL truncation failed; retrying later", "logPages", logPages, "walBytes", walBefore, "error", err)
		} else if walAfter := s.walFileSize(); walBefore > walAfter && walBefore-walAfter >= 4*1024*1024 {
			s.logger.Info("Truncated oversized database WAL file", "beforeBytes", walBefore, "afterBytes", walAfter)
		}
		return
	}
	if logPages >= walTruncatePages*2 || walBefore >= walTruncateBytes*2 {
		// Transient readers can prevent a single passive pass from draining the WAL; run TRUNCATE
		// (which honors busy_timeout) so the WAL file cannot stay bloated across upgrades or spikes.
		if tBusy, tPages, tCopied, err := s.checkpointStats(ctx, "TRUNCATE"); err != nil || tBusy != 0 {
			s.logger.Warn("Database WAL is large because active readers prevented full truncation", "logPages", logPages, "walBytes", walBefore, "copied", copied, "busy", busy, "truncateBusy", tBusy, "truncatePages", tPages, "truncateCopied", tCopied, "error", err)
		} else if walAfter := s.walFileSize(); walBefore > walAfter && walBefore-walAfter >= 4*1024*1024 {
			s.logger.Info("Truncated oversized database WAL file", "beforeBytes", walBefore, "afterBytes", walAfter)
		}
	}
}

// checkpointLoop keeps a wall-clock ticker of its own: it is housekeeping, not something tests step through.
func (s *Store) checkpointLoop(ctx context.Context, ticker *time.Ticker) {
	defer close(s.checkpointDone)
	defer ticker.Stop()
	// Reclaim a legacy oversized WAL file right after boot/upgrade instead of waiting for write activity.
	if s.walFileSize() >= walTruncateBytes {
		s.checkpointAndTruncateIfOversized(ctx)
	}
	for {
		select {
		case <-ctx.Done():
			return
		case <-s.checkpointStop:
			return
		case <-ticker.C:
			s.checkpointAndTruncateIfOversized(ctx)
		}
	}
}

// Checkpoint copies committed pages from the write-ahead log into the database file. PASSIVE never waits; TRUNCATE
// (used when closing) waits for readers and empties the log.
func (s *Store) Checkpoint(ctx context.Context, mode string) error {
	_, _, _, err := s.checkpointStats(ctx, mode)
	return err
}

func (s *Store) checkpointStats(ctx context.Context, mode string) (busy, logPages, copied int, err error) {
	if mode != "PASSIVE" && mode != "TRUNCATE" {
		return 0, 0, 0, fmt.Errorf("不支持的检查点模式 %s", mode)
	}
	ctx, cancel := context.WithTimeout(ctx, time.Minute)
	defer cancel()
	if err := s.checkpointer.QueryRowContext(ctx, "PRAGMA wal_checkpoint("+mode+")").Scan(&busy, &logPages, &copied); err != nil {
		return 0, 0, 0, fmt.Errorf("执行数据库检查点失败：%w", err)
	}
	return busy, logPages, copied, nil
}
