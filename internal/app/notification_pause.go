// Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor

package app

import (
	"context"
	"fmt"
	"reflect"
	"slices"
	"time"

	"github.com/LFenX/lg-monitor/internal/rules"
	"github.com/LFenX/lg-monitor/internal/store"
)

type pausePersistence interface {
	BeginPauseRecovery(context.Context) (int64, error)
	PreparePauseResumes(context.Context) error
	PendingPauseNotificationsAfter(context.Context, int64) ([]store.PauseNotification, error)
	CompletePauseNotification(context.Context, string, string) error
	NotificationPause(context.Context) (store.NotificationPause, error)
}

func (q *notificationQueue) advancePause(ctx context.Context) error {
	db, ok := q.store.(pausePersistence)
	if !ok {
		return nil
	}
	if !q.pauseRecoveryReady {
		watermark, err := db.BeginPauseRecovery(ctx)
		if err != nil {
			return err
		}
		q.pauseRetryThrough, q.pauseRecoveryReady = watermark, true
	}
	if err := db.PreparePauseResumes(ctx); err != nil {
		return err
	}
	state, err := db.NotificationPause(ctx)
	if err != nil {
		return err
	}
	if q.lastPause == nil || !reflect.DeepEqual(*q.lastPause, state) {
		if observer, ok := q.observer.(interface{ Pause(store.NotificationPause) }); ok {
			observer.Pause(state)
		}
		q.lastPause = &state
	}
	items, err := db.PendingPauseNotificationsAfter(ctx, q.pauseCursor)
	if err != nil {
		return err
	}
	for _, item := range items {
		// Progress past blocked destinations; the durable event remains pending for the next sweep.
		q.pauseCursor = item.EventID
		key := item.Alert.ID + "\x00" + item.Alert.NotificationKey
		q.mu.Lock()
		busy := q.pauseFlights[key]
		q.mu.Unlock()
		if busy {
			continue
		}
		if item.Alert.NotificationAt < q.now().Add(-24*time.Hour).UnixMilli() {
			if err := db.CompletePauseNotification(ctx, item.Alert.ID, item.Alert.NotificationKey); err != nil {
				return err
			}
			continue
		}
		if policy, ok := q.store.(rules.NotificationPolicy); ok {
			decision, err := q.readDecision(ctx, policy, item.Alert)
			if err != nil {
				return err
			}
			if decision.Suppressed != "" {
				if err := db.CompletePauseNotification(ctx, item.Alert.ID, item.Alert.NotificationKey); err != nil {
					return err
				}
				continue
			}
		}
		job, jobErr := q.job(item.Alert)
		if jobErr == nil {
			channels := job.notifiers[:0]
			for _, channel := range job.notifiers {
				if slices.Contains(item.Successful, channel.ID) || slices.Contains(item.Skipped, channel.ID) || item.Attempted[channel.ID] > q.pauseRetryThrough || (item.Alert.State == rules.StateResolved && !slices.Contains(item.Allowed, channel.ID)) {
					continue
				}
				if _, _, allowed := q.prepareDelivery(ctx, job, channel); allowed {
					channels = append(channels, channel)
				}
			}
			job.notifiers = channels
		}
		if jobErr != nil || len(job.notifiers) == 0 {
			if err := db.CompletePauseNotification(ctx, item.Alert.ID, item.Alert.NotificationKey); err != nil {
				return err
			}
			continue
		}
		q.mu.Lock()
		if q.pauseFlights == nil {
			q.pauseFlights = map[string]bool{}
		}
		q.pauseFlights[key] = true
		q.mu.Unlock()
		job.finish = func() { q.mu.Lock(); delete(q.pauseFlights, key); q.mu.Unlock() }
		select {
		case q.jobs <- job:
		case <-ctx.Done():
			job.finish()
			return fmt.Errorf("暂停补发入队已取消：%w", ctx.Err())
		default:
			job.finish()
			return ErrNotificationQueueFull
		}
	}
	if len(items) < 256 {
		q.pauseCursor = 0
	}
	return nil
}
