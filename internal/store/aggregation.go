// Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor

package store

import (
	"context"
	"database/sql"
	"fmt"
)

const minuteMS int64 = 60000
const hourMS int64 = 3600000

func floorBucket(ts, width int64) int64 {
	remainder := ts % width
	if remainder < 0 {
		remainder += width
	}
	return ts - remainder
}

type aggregateMetric struct {
	collector, target, name, resource, probe string
	samples                                  int64
	sum, maximum                             float64
}
type aggregateProbe struct {
	collector, target, probe string
	samples, successes       int64
	sum                      float64
}
type aggregateBucket struct {
	level     string
	source    string
	ts        int64
	version   int64
	finalized bool
	metrics   []aggregateMetric
	probes    []aggregateProbe
}
type aggregateSource interface {
	Next(context.Context, string, int64) (aggregateBucket, bool, error)
}

type sqliteAggregates struct{ db *sql.DB }

func (s sqliteAggregates) Next(ctx context.Context, level string, end int64) (aggregateBucket, bool, error) {
	bucket := aggregateBucket{level: level}
	width := minuteMS
	if level == "hour" {
		width = hourMS
	}
	tx, err := s.db.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return bucket, false, fmt.Errorf("开始汇总只读快照失败：%w", err)
	}
	defer tx.Rollback()
	err = tx.QueryRowContext(ctx, `SELECT d.source_table,d.ts,d.version,coalesce(s.finalized,0) FROM rollup_dirty d
LEFT JOIN rollup_state s ON s.source_table=d.source_table AND s.level=d.level AND s.ts=d.ts
WHERE d.level=? AND d.ts<=?-?-30000 ORDER BY d.ts,d.source_table LIMIT 1`, level, end, width).Scan(&bucket.source, &bucket.ts, &bucket.version, &bucket.finalized)
	if err == sql.ErrNoRows {
		return bucket, false, nil
	}
	if err != nil {
		return bucket, false, fmt.Errorf("读取待汇总时间桶失败：%w", err)
	}
	if !bucket.finalized {
		if level == "minute" {
			err = readMinute(ctx, tx, &bucket)
		} else {
			err = readHour(ctx, tx, &bucket)
		}
	}
	return bucket, true, err
}

func readMetricRows(ctx context.Context, tx *sql.Tx, bucket *aggregateBucket, query string, args ...any) error {
	rows, err := tx.QueryContext(ctx, query, args...)
	if err != nil {
		return fmt.Errorf("读取指标汇总失败：%w", err)
	}
	defer rows.Close()
	for rows.Next() {
		var value aggregateMetric
		if err := rows.Scan(&value.collector, &value.target, &value.name, &value.resource, &value.probe, &value.samples, &value.sum, &value.maximum); err != nil {
			return fmt.Errorf("读取指标汇总字段失败：%w", err)
		}
		bucket.metrics = append(bucket.metrics, value)
	}
	if err := rows.Err(); err != nil {
		return fmt.Errorf("遍历指标汇总失败：%w", err)
	}
	return nil
}

func readProbeRows(ctx context.Context, tx *sql.Tx, bucket *aggregateBucket, query string, args ...any) error {
	rows, err := tx.QueryContext(ctx, query, args...)
	if err != nil {
		return fmt.Errorf("读取探测汇总失败：%w", err)
	}
	defer rows.Close()
	for rows.Next() {
		var value aggregateProbe
		if err := rows.Scan(&value.collector, &value.target, &value.probe, &value.samples, &value.successes, &value.sum); err != nil {
			return fmt.Errorf("读取探测汇总字段失败：%w", err)
		}
		bucket.probes = append(bucket.probes, value)
	}
	if err := rows.Err(); err != nil {
		return fmt.Errorf("遍历探测汇总失败：%w", err)
	}
	return nil
}

func readMinute(ctx context.Context, tx *sql.Tx, bucket *aggregateBucket) error {
	from, to := bucket.ts, bucket.ts+minuteMS
	switch bucket.source {
	case "probe_results":
		return readProbeRows(ctx, tx, bucket, `SELECT collector_id,target_id,probe,count(*),sum(CASE WHEN ok THEN 1 ELSE 0 END),total(latency_ms)
FROM probe_results WHERE ts>=? AND ts<? GROUP BY collector_id,target_id,probe`, from, to)

	case "script_metrics":
		return readMetricRows(ctx, tx, bucket, `SELECT collector_id,target_id,'script.'||name,'',probe,count(*),total(value),max(value)
FROM script_metrics WHERE ts>=? AND ts<? GROUP BY collector_id,target_id,name,probe`, from, to)

	case "system_metrics":
		rows, err := tx.QueryContext(ctx, `SELECT collector_id,
  count(cpu), total(cpu), max(cpu),
  count(memory_total), total(memory_total), max(memory_total),
  count(memory_used), total(memory_used), max(memory_used),
  count(memory_available), total(memory_available), max(memory_available),
  count(memory_percent), total(memory_percent), max(memory_percent),
  count(uptime), total(uptime), max(uptime),
  count(swap_pct), total(swap_pct), max(swap_pct),
  count(load1), total(load1), max(load1)
FROM (
  SELECT collector_id, cpu, memory_total, memory_used, memory_available, memory_percent, uptime,
    CASE WHEN json_extract(detail,'$.swapTotal')>0 THEN json_extract(detail,'$.swapPercent') END AS swap_pct,
    json_extract(detail,'$.load1') AS load1
  FROM system_metrics WHERE ts>=? AND ts<?
) GROUP BY collector_id`, from, to)
		if err != nil {
			return fmt.Errorf("读取系统指标分钟汇总失败：%w", err)
		}
		defer rows.Close()
		names := [8]string{
			"system.cpu_percent",
			"system.memory_total_bytes",
			"system.memory_used_bytes",
			"system.memory_available_bytes",
			"system.memory_percent",
			"system.uptime_seconds",
			"system.swap_percent",
			"system.load1",
		}
		for rows.Next() {
			var collector string
			var cnt [8]int64
			var sum [8]float64
			var maximum [8]sql.NullFloat64
			if err := rows.Scan(
				&collector,
				&cnt[0], &sum[0], &maximum[0],
				&cnt[1], &sum[1], &maximum[1],
				&cnt[2], &sum[2], &maximum[2],
				&cnt[3], &sum[3], &maximum[3],
				&cnt[4], &sum[4], &maximum[4],
				&cnt[5], &sum[5], &maximum[5],
				&cnt[6], &sum[6], &maximum[6],
				&cnt[7], &sum[7], &maximum[7],
			); err != nil {
				return fmt.Errorf("读取系统指标分钟汇总字段失败：%w", err)
			}
			for i, name := range names {
				if cnt[i] > 0 && maximum[i].Valid {
					bucket.metrics = append(bucket.metrics, aggregateMetric{
						collector: collector,
						name:      name,
						samples:   cnt[i],
						sum:       sum[i],
						maximum:   maximum[i].Float64,
					})
				}
			}
		}
		if err := rows.Err(); err != nil {
			return fmt.Errorf("遍历系统指标分钟汇总失败：%w", err)
		}
		return nil

	case "disk_metrics":
		rows, err := tx.QueryContext(ctx, `SELECT collector_id, path,
  count(total), total(total), max(total),
  count(used), total(used), max(used),
  count(free), total(free), max(free),
  count(used_percent), total(used_percent), max(used_percent)
FROM disk_metrics WHERE ts>=? AND ts<? GROUP BY collector_id, path`, from, to)
		if err != nil {
			return fmt.Errorf("读取磁盘指标分钟汇总失败：%w", err)
		}
		defer rows.Close()
		names := [4]string{"disk.total_bytes", "disk.used_bytes", "disk.free_bytes", "disk.used_percent"}
		for rows.Next() {
			var collector, path string
			var cnt [4]int64
			var sum [4]float64
			var maximum [4]sql.NullFloat64
			if err := rows.Scan(
				&collector, &path,
				&cnt[0], &sum[0], &maximum[0],
				&cnt[1], &sum[1], &maximum[1],
				&cnt[2], &sum[2], &maximum[2],
				&cnt[3], &sum[3], &maximum[3],
			); err != nil {
				return fmt.Errorf("读取磁盘指标分钟汇总字段失败：%w", err)
			}
			for i, name := range names {
				if cnt[i] > 0 && maximum[i].Valid {
					bucket.metrics = append(bucket.metrics, aggregateMetric{
						collector: collector,
						name:      name,
						resource:  path,
						samples:   cnt[i],
						sum:       sum[i],
						maximum:   maximum[i].Float64,
					})
				}
			}
		}
		if err := rows.Err(); err != nil {
			return fmt.Errorf("遍历磁盘指标分钟汇总失败：%w", err)
		}
		return nil

	case "network_metrics":
		rows, err := tx.QueryContext(ctx, `SELECT collector_id, name,
  count(bytes_sent), total(bytes_sent), max(bytes_sent),
  count(bytes_received), total(bytes_received), max(bytes_received),
  count(send_bytes_per_sec), total(send_bytes_per_sec), max(send_bytes_per_sec),
  count(receive_bytes_per_sec), total(receive_bytes_per_sec), max(receive_bytes_per_sec)
FROM network_metrics
WHERE ts>=? AND ts<? AND (bytes_sent>0 OR bytes_received>0 OR send_bytes_per_sec>0 OR receive_bytes_per_sec>0)
GROUP BY collector_id, name`, from, to)
		if err != nil {
			return fmt.Errorf("读取网络指标分钟汇总失败：%w", err)
		}
		defer rows.Close()
		names := [4]string{"network.bytes_sent", "network.bytes_received", "network.send_bytes_per_sec", "network.receive_bytes_per_sec"}
		for rows.Next() {
			var collector, iface string
			var cnt [4]int64
			var sum [4]float64
			var maximum [4]sql.NullFloat64
			if err := rows.Scan(
				&collector, &iface,
				&cnt[0], &sum[0], &maximum[0],
				&cnt[1], &sum[1], &maximum[1],
				&cnt[2], &sum[2], &maximum[2],
				&cnt[3], &sum[3], &maximum[3],
			); err != nil {
				return fmt.Errorf("读取网络指标分钟汇总字段失败：%w", err)
			}
			for i, name := range names {
				if cnt[i] > 0 && maximum[i].Valid {
					bucket.metrics = append(bucket.metrics, aggregateMetric{
						collector: collector,
						name:      name,
						resource:  iface,
						samples:   cnt[i],
						sum:       sum[i],
						maximum:   maximum[i].Float64,
					})
				}
			}
		}
		if err := rows.Err(); err != nil {
			return fmt.Errorf("遍历网络指标分钟汇总失败：%w", err)
		}
		return nil

	case "process_samples":
		rows, err := tx.QueryContext(ctx, `SELECT collector_id, target_id,
  count(*), total(cpu), max(cpu), total(rss), max(rss)
FROM (
  SELECT collector_id, target_id, ts, total(cpu) AS cpu, total(rss) AS rss
  FROM process_samples WHERE ts>=? AND ts<?
  GROUP BY collector_id, target_id, ts
) GROUP BY collector_id, target_id`, from, to)
		if err != nil {
			return fmt.Errorf("读取进程指标分钟汇总失败：%w", err)
		}
		defer rows.Close()
		for rows.Next() {
			var collector, target string
			var samples int64
			var cpuSum, cpuMax, rssSum, rssMax float64
			if err := rows.Scan(&collector, &target, &samples, &cpuSum, &cpuMax, &rssSum, &rssMax); err != nil {
				return fmt.Errorf("读取进程指标分钟汇总字段失败：%w", err)
			}
			if samples > 0 {
				bucket.metrics = append(bucket.metrics,
					aggregateMetric{collector: collector, target: target, name: "process.cpu_percent", samples: samples, sum: cpuSum, maximum: cpuMax},
					aggregateMetric{collector: collector, target: target, name: "process.rss_bytes", samples: samples, sum: rssSum, maximum: rssMax},
				)
			}
		}
		if err := rows.Err(); err != nil {
			return fmt.Errorf("遍历进程指标分钟汇总失败：%w", err)
		}
		return nil

	default:
		return fmt.Errorf("未知的汇总来源表 %s", bucket.source)
	}
}

func readHour(ctx context.Context, tx *sql.Tx, bucket *aggregateBucket) error {
	if bucket.source == "probe_results" {
		return readProbeRows(ctx, tx, bucket, `SELECT collector_id,target_id,probe,sum(samples),sum(successes),total(latency_sum)
FROM probe_minute WHERE ts>=? AND ts<? GROUP BY collector_id,target_id,probe`, bucket.ts, bucket.ts+hourMS)
	}
	return readMetricRows(ctx, tx, bucket, `SELECT collector_id,target_id,name,resource,probe,sum(samples),total(sum_value),max(max_value)
FROM metric_minute WHERE source_table=? AND ts>=? AND ts<? GROUP BY collector_id,target_id,name,resource,probe`, bucket.source, bucket.ts, bucket.ts+hourMS)
}
