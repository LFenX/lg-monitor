// Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor

package store

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/url"
	"os"
	"path/filepath"
	"sync"
	"sync/atomic"
	"time"

	"github.com/LFenX/lg-monitor/internal/config"
	"github.com/LFenX/lg-monitor/internal/pipeline"
	"github.com/LFenX/lg-monitor/internal/provenance"
	_ "modernc.org/sqlite"
)

type Writer interface {
	pipeline.Sink
	Flush(context.Context) error
}
type Reader interface {
	CurrentTargets(context.Context) ([]TargetRecord, error)
}

type Ticker interface {
	Ticks() <-chan time.Time
	Stop()
}
type Clock interface{ NewTicker(time.Duration) Ticker }
type nativeClock struct{}
type nativeTicker struct{ *time.Ticker }

func (nativeClock) NewTicker(interval time.Duration) Ticker {
	return nativeTicker{time.NewTicker(interval)}
}
func (t nativeTicker) Ticks() <-chan time.Time { return t.C }

type Options struct {
	Path               string
	Now                func() time.Time
	Clock              Clock
	Logger             *slog.Logger
	MaxPending         int
	Retention          config.Retention
	DisableMaintenance bool
	ArchiveDir         string
	DisableArchive     bool
}

type request struct {
	record     *record
	action     func(context.Context, *sql.Tx) error
	rawAction  func(context.Context, *sql.DB) error
	postCommit func()
	done       chan error
	ctx        context.Context
}

type Store struct {
	path              string
	db                *sql.DB
	now               func() time.Time
	clock             Clock
	requests          chan request
	stopping, done    chan struct{}
	mu                sync.RWMutex
	once              sync.Once
	failureMu         sync.Mutex
	failure           error
	closeErr          error
	logger            *slog.Logger
	maxPending        int
	dropped           atomic.Uint64
	maintenance       chan request
	maintenanceGate   chan struct{}
	maintenanceDone   chan struct{}
	maintenanceCancel context.CancelFunc
	maintenanceView   *View
	aggregates        aggregateSource
	retentionMu       sync.RWMutex
	retention         config.RetentionDurations
	ruleErrorChanges  chan struct{}
	// tasksArrived lets the first task inventory after start be judged at once rather than at the next minute.
	tasksArrived        chan struct{}
	tasksNoticed        atomic.Bool
	tasksMu             sync.RWMutex
	tasks               []TaskWatch
	healthTargets       []config.Target
	rollupMu            sync.Mutex
	lastRollup          int64
	lastVacuum          int64
	lastVacuumAttempt   int64
	lastIdleNetClean    int64
	lastArchiveClean    int64
	lastArchiveTTL      time.Duration
	lastOptimize        int64
	lastPruneAt         int64
	lastArchiveAt       int64
	lastArchivedRecords int
	vacuuming           atomic.Bool
	watermarkMu         sync.RWMutex
	watermarks          map[string]int64
	watermarksLoaded    bool
	hostnameMu          sync.RWMutex
	hostnames           map[string]string
	knownCollectors     map[string]bool
	inboxMu             sync.RWMutex
	inboxNonEmpty       map[string]bool
	inventoryMu         sync.RWMutex
	inventoryCache      map[inventoryCacheKey]inventoryCacheEntry
	healthWritesMu      sync.Mutex
	healthWriteSeq      uint64
	healthWriteRing     [256]healthWriteEntry
	archiveDir          string
	disableArchive      bool
	maxArchiveBytes     int64
	// checkpointer copies the write-ahead log into the database file off the writer's path; see checkpoint.go.
	checkpointer     *sql.DB
	checkpointStop   chan struct{}
	checkpointCancel context.CancelFunc
	checkpointDone   chan struct{}
}

func Open(ctx context.Context, options Options) (*Store, error) {
	if options.Path == "" {
		return nil, fmt.Errorf("数据库路径不能为空")
	}
	if options.Now == nil {
		options.Now = time.Now
	}
	if options.Clock == nil {
		options.Clock = nativeClock{}
	}
	if options.Logger == nil {
		options.Logger = slog.Default()
	}
	if options.MaxPending == 0 {
		options.MaxPending = 10_000
	}
	if options.MaxPending < 1 {
		return nil, fmt.Errorf("原始采样积压上限必须大于零")
	}
	retention, err := options.Retention.Effective()
	if err != nil {
		return nil, err
	}
	path, err := filepath.Abs(options.Path)
	if err != nil {
		return nil, fmt.Errorf("解析数据库路径失败：%w", err)
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return nil, fmt.Errorf("创建数据库目录失败：%w", err)
	}
	uriPath := filepath.ToSlash(path)
	if filepath.VolumeName(path) != "" {
		uriPath = "/" + uriPath
	}
	uri := url.URL{Scheme: "file", Path: uriPath}
	// The writer never checkpoints at commit time; checkpointLoop does it on its own connection.
	// NORMAL synchronous in WAL mode avoids per-commit fsync stalls while remaining safe on process crash,
	// and journal_size_limit keeps the WAL file from staying gigabytes wide after a busy burst.
	query := url.Values{"_pragma": {"busy_timeout(5000)", "foreign_keys(1)", "journal_mode(WAL)", "synchronous(NORMAL)", "wal_autocheckpoint(0)", "cache_size(-8000)", "temp_store(MEMORY)", "journal_size_limit(16777216)"}, "_txlock": {"immediate"}}
	uri.RawQuery = query.Encode()
	db, err := sql.Open("sqlite", uri.String())
	if err != nil {
		return nil, fmt.Errorf("打开监控数据库失败：%w", err)
	}
	db.SetMaxOpenConns(1)
	db.SetMaxIdleConns(1)
	if err := db.PingContext(ctx); err != nil {
		db.Close()
		return nil, fmt.Errorf("连接监控数据库失败：%w", err)
	}
	// Enable INCREMENTAL auto_vacuum on brand-new databases before any tables are created so future
	// freelist reclamation can run in bounded non-blocking chunks instead of full-database VACUUM.
	var schemaCount, autoVac int64
	if err := db.QueryRowContext(ctx, `SELECT (SELECT count(*) FROM sqlite_schema), (SELECT auto_vacuum FROM pragma_auto_vacuum())`).Scan(&schemaCount, &autoVac); err == nil && schemaCount == 0 && autoVac == 0 {
		if _, err := db.ExecContext(ctx, `PRAGMA auto_vacuum = INCREMENTAL; VACUUM;`); err != nil {
			db.Close()
			return nil, fmt.Errorf("设置数据库增量回收模式失败：%w", err)
		}
	}
	if _, err := db.ExecContext(ctx, fmt.Sprintf("PRAGMA application_id = %d", provenance.SQLiteApplicationID)); err != nil {
		db.Close()
		return nil, fmt.Errorf("写入数据库标识失败：%w", err)
	}
	if err := migrate(ctx, db, options.Now); err != nil {
		db.Close()
		return nil, err
	}
	if repaired, err := reconcileOrphanedOffsets(ctx, db); err != nil {
		db.Close()
		return nil, err
	} else if repaired > 0 {
		options.Logger.Warn("Reconciled orphaned collector_offsets with empty inbox", "count", repaired)
	}
	inboxNonEmpty, err := loadNonEmptyInboxCollectors(ctx, db)
	if err != nil {
		db.Close()
		return nil, err
	}
	view, err := OpenViewWithClock(ctx, path, options.Now)
	if err != nil {
		db.Close()
		return nil, err
	}
	view.db.SetMaxOpenConns(4)
	view.db.SetMaxIdleConns(2)
	view.db.SetConnMaxIdleTime(time.Minute)
	cpURI := url.URL{Scheme: "file", Path: uriPath, RawQuery: url.Values{"_pragma": {"busy_timeout(5000)", "journal_mode(WAL)", "synchronous(NORMAL)", "wal_autocheckpoint(0)", "cache_size(-1000)", "journal_size_limit(16777216)"}}.Encode()}
	checkpointer, err := openCheckpointer(ctx, cpURI.String())
	if err != nil {
		view.Close()
		db.Close()
		return nil, err
	}
	archiveDir := options.ArchiveDir
	if archiveDir == "" {
		archiveDir = filepath.Join(filepath.Dir(path), "archives")
	}
	maintenanceCtx, cancel := context.WithCancel(context.Background())
	checkpointCtx, checkpointCancel := context.WithCancel(context.Background())
	s := &Store{path: path, db: db, now: options.Now, clock: options.Clock, requests: make(chan request, 2048), stopping: make(chan struct{}), done: make(chan struct{}), logger: options.Logger, maxPending: options.MaxPending,
		maintenance: make(chan request, 1), maintenanceGate: make(chan struct{}, 1), maintenanceDone: make(chan struct{}), maintenanceCancel: cancel, maintenanceView: view, aggregates: sqliteAggregates{db: view.db}, retention: retention, ruleErrorChanges: make(chan struct{}, 1), tasksArrived: make(chan struct{}, 1),
		watermarks: make(map[string]int64), hostnames: make(map[string]string), knownCollectors: make(map[string]bool),
		inboxNonEmpty: inboxNonEmpty, inventoryCache: make(map[inventoryCacheKey]inventoryCacheEntry),
		archiveDir: archiveDir, disableArchive: options.DisableArchive, maxArchiveBytes: defaultMaxArchiveBytes,
		checkpointer: checkpointer, checkpointStop: make(chan struct{}), checkpointCancel: checkpointCancel, checkpointDone: make(chan struct{})}
	flushTicker := s.clock.NewTicker(500 * time.Millisecond)
	go s.writeLoop(flushTicker)
	go s.checkpointLoop(checkpointCtx, time.NewTicker(checkpointInterval))
	if options.DisableMaintenance {
		close(s.maintenanceDone)
	} else {
		go s.maintenanceLoop(maintenanceCtx, s.clock.NewTicker(time.Minute))
	}
	return s, nil
}

func (s *Store) readDB() *sql.DB {
	if s.maintenanceView != nil && s.maintenanceView.db != nil {
		return s.maintenanceView.db
	}
	return s.db
}

func (s *Store) Err() error     { s.failureMu.Lock(); defer s.failureMu.Unlock(); return s.failure }
func (s *Store) fail(err error) { s.failureMu.Lock(); s.failure = err; s.failureMu.Unlock() }

func (s *Store) stoppedError() error {
	if err := s.Err(); err != nil {
		return err
	}
	return fmt.Errorf("监控存储已关闭：%w", io.ErrClosedPipe)
}

func (s *Store) submit(ctx context.Context, req request) error {
	if err := ctx.Err(); err != nil {
		return fmt.Errorf("数据库写入已取消：%w", err)
	}
	s.mu.RLock()
	defer s.mu.RUnlock()
	select {
	case <-s.stopping:
		return s.stoppedError()
	case <-s.done:
		return s.stoppedError()
	default:
	}
	select {
	case <-ctx.Done():
		return fmt.Errorf("数据库写入已取消：%w", ctx.Err())
	case <-s.stopping:
		return s.stoppedError()
	case <-s.done:
		return s.stoppedError()
	case s.requests <- req:
		return nil
	}
}

func (s *Store) operation(ctx context.Context, action func(context.Context, *sql.Tx) error) error {
	return s.operationWithPostCommit(ctx, action, nil)
}

func (s *Store) operationWithPostCommit(ctx context.Context, action func(context.Context, *sql.Tx) error, postCommit func()) error {
	done := make(chan error, 1)
	if err := s.submit(ctx, request{ctx: ctx, action: action, postCommit: postCommit, done: done}); err != nil {
		return err
	}
	select {
	case err := <-done:
		return err
	case <-ctx.Done():
		return fmt.Errorf("等待数据库提交已取消：%w", ctx.Err())
	case <-s.done:
		select {
		case err := <-done:
			return err
		default:
			return s.stoppedError()
		}
	}
}

func (s *Store) Flush(ctx context.Context) error { return s.operation(ctx, nil) }

func (s *Store) Close() error {
	s.once.Do(func() {
		s.maintenanceCancel()
		<-s.maintenanceDone
		close(s.stopping)
		s.mu.Lock()
		close(s.requests)
		s.mu.Unlock()
		<-s.done
		s.checkpointCancel()
		close(s.checkpointStop)
		<-s.checkpointDone
		// Close our own maintenance reader before truncating so it cannot hold a read mark against WAL truncation.
		maintClose := s.maintenanceView.Close()
		final := s.truncateWALWithRetry(context.Background())
		s.closeErr = errors.Join(s.Err(), maintClose, final, s.checkpointer.Close(), s.db.Close())
	})
	if s.closeErr != nil {
		return fmt.Errorf("关闭监控存储失败：%w", s.closeErr)
	}
	return nil
}

func (s *Store) writeLoop(flushTicker Ticker) {
	defer close(s.done)
	defer flushTicker.Stop()
	batch := rawBuffer{limit: s.maxPending}
	var retry Ticker
	var retryTicks <-chan time.Time
	delay := 500 * time.Millisecond
	stopRetry := func() {
		if retry != nil {
			retry.Stop()
		}
		retry, retryTicks = nil, nil
	}
	defer stopRetry()
	flush := func(force bool) error {
		if len(batch.rows) == 0 {
			return nil
		}
		if retryTicks != nil && !force {
			return s.Err()
		}
		err := s.appendBatch(context.Background(), batch.ordered())
		if err != nil {
			s.fail(err)
			s.logger.Warn("Raw sample batch failed; retaining records for retry", "pending", len(batch.rows), "retryDelay", delay, "error", err)
			stopRetry()
			retry = s.clock.NewTicker(delay)
			retryTicks = retry.Ticks()
			delay = min(delay*2, 30*time.Second)
			return err
		}
		batch.clear()
		stopRetry()
		delay = 500 * time.Millisecond
		s.fail(nil)
		return err
	}
	handle := func(req request, ok bool) bool {
		if !ok {
			if err := flush(true); err != nil {
				s.fail(err)
			}
			return true
		}
		var err error
		if req.record != nil {
			if batch.append(*req.record) {
				s.dropped.Add(1)
				s.logger.Warn("Raw sample backlog full; dropped oldest sample", "dropped", s.dropped.Load(), "limit", s.maxPending)
			}
			if len(batch.rows) >= min(500, s.maxPending) && retryTicks == nil {
				err = flush(false)
			}
		} else {
			if req.ctx != nil && req.ctx.Err() != nil {
				req.done <- req.ctx.Err()
				return false
			}
			if req.action == nil {
				err = flush(false)
			} else {
				// Best-effort flush raw samples only when not in retry backoff, so transient raw-sample
				// write errors never paralyze alert transitions, heartbeats, or notification audits.
				if retryTicks == nil {
					_ = flush(false)
				}
				txCtx := req.ctx
				if txCtx == nil {
					txCtx = context.Background()
				}
				err = s.transaction(txCtx, req.action)
				if err == nil && req.postCommit != nil {
					req.postCommit()
				}
			}
			req.done <- err
		}
		if err != nil {
			s.logger.Warn("Storage operation failed; writer remains active", "error", err)
		}
		return false
	}
	var pending *request
	for {
		// Maintenance yields between commits; queued collection and control operations take priority.
		select {
		case req, ok := <-s.requests:
			if handle(req, ok) {
				return
			}
			continue
		default:
		}
		if pending != nil {
			err := pending.ctx.Err()
			if err == nil {
				err = flush(false)
			}
			if err == nil {
				if pending.rawAction != nil {
					err = pending.rawAction(pending.ctx, s.db)
				} else if pending.action != nil {
					err = s.transaction(pending.ctx, pending.action)
				}
				if err == nil && pending.postCommit != nil {
					pending.postCommit()
				}
			}
			pending.done <- err
			pending = nil
			continue
		}
		var err error
		select {
		case req, ok := <-s.requests:
			if handle(req, ok) {
				return
			}
		case req := <-s.maintenance:
			pending = &req
		case <-flushTicker.Ticks():
			if retryTicks != nil {
				continue
			}
			err = flush(false)
		case <-retryTicks:
			stopRetry()
			err = flush(true)
		}
		if err != nil {
			s.logger.Warn("Storage operation failed; writer remains active", "error", err)
		}
	}
}

type rawBuffer struct {
	rows  []record
	head  int
	limit int
}

func (b *rawBuffer) append(row record) bool {
	if len(b.rows) < b.limit {
		b.rows = append(b.rows, row)
		return false
	}
	b.rows[b.head] = row
	b.head = (b.head + 1) % b.limit
	return true
}

func (b *rawBuffer) ordered() []record {
	if b.head == 0 {
		return b.rows
	}
	rows := make([]record, 0, len(b.rows))
	rows = append(rows, b.rows[b.head:]...)
	return append(rows, b.rows[:b.head]...)
}

func (b *rawBuffer) clear() {
	clear(b.rows)
	b.rows, b.head = b.rows[:0], 0
}

func (s *Store) transaction(ctx context.Context, action func(context.Context, *sql.Tx) error) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("开始数据库写入失败：%w", err)
	}
	defer tx.Rollback()
	if err := action(ctx, tx); err != nil {
		return err
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("提交数据库写入失败：%w", err)
	}
	return nil
}
