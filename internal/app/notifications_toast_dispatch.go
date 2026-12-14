// Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor

package app

import (
	"context"
	"crypto/rand"
	"strings"
	"time"

	"github.com/LFenX/lg-monitor/internal/config"
	"github.com/LFenX/lg-monitor/internal/notify"
	"github.com/LFenX/lg-monitor/internal/notify/cards"
	"github.com/LFenX/lg-monitor/internal/rules"
)

const maxToastBatch = 50

func (q *notificationDeliveryQueue) isClosed() bool {
	q.mu.Lock()
	defer q.mu.Unlock()
	return q.closed
}

func (q *notificationDeliveryQueue) drainImmediate(limit int) []notificationDelivery {
	q.mu.Lock()
	defer q.mu.Unlock()
	var out []notificationDelivery
	for len(q.pending) > 0 && len(out) < limit {
		item := q.pending[0]
		q.pending = q.pending[1:]
		q.inflight[item.alertID()] = true
		out = append(out, item)
	}
	if len(q.pending) == 0 {
		q.pending = nil
	}
	return out
}

func (q *notificationQueue) completeDeliveryBatch(item notificationDelivery, matched bool) {
	item.batch.mu.Lock()
	defer item.batch.mu.Unlock()
	item.batch.left--
	item.batch.matched = item.batch.matched || matched
	if item.batch.left == 0 && !item.batch.matched {
		q.logger.Info("All notification channels filtered out", "alert", item.job.input.Alert.ID)
	}
	if item.batch.left == 0 && item.job.finish != nil {
		item.job.finish()
	}
}

func (q *notificationQueue) recordChannelSkip(ctx context.Context, alert rules.Alert, channel config.Notifier, reason string) {
	auditCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
	defer cancel()
	attempt := notify.Attempt{
		ID:         "skip-" + rand.Text(),
		AlertID:    alert.ID,
		State:      alert.State,
		EventKey:   alert.NotificationKey,
		NotifierID: channel.ID,
		TS:         q.now().UTC().UnixMilli(),
		Skipped:    true,
		Error:      reason,
	}
	if err := q.store.RecordNotification(auditCtx, attempt); err != nil {
		q.logger.Error("Failed to record skipped notification", "notifier", channel.ID, "alert", alert.ID)
	}
}

func channelSkipReason(channel config.Notifier, alert rules.Alert, now time.Time) (string, bool) {
	if !channel.IsEnabled() {
		return "通知渠道已停用", true
	}
	if alert.State == rules.StateResolved && !channel.ShouldNotifyResolved() {
		return "已关闭恢复通知", true
	}
	if channel.QuietHours != nil && channel.QuietHours.Active(now) {
		if !(channel.QuietHours.AllowCritical && alert.State == rules.StateFiring && alert.Severity == "critical") {
			if channel.QuietHours.EffectiveMode() == "suppress" {
				return "免打扰时段已跳过通知", true
			}
		}
	}
	return "", false
}

func quietHoursSilent(channel config.Notifier, alert rules.Alert, now time.Time) bool {
	if channel.QuietHours == nil || !channel.QuietHours.Active(now) {
		return false
	}
	if channel.QuietHours.AllowCritical && alert.State == rules.StateFiring && alert.Severity == "critical" {
		return false
	}
	return channel.QuietHours.EffectiveMode() == "silent"
}

type readyToastItem struct {
	item    notificationDelivery
	job     notificationJob
	channel config.Notifier
}

func (q *notificationQueue) collectToastBatch(ctx context.Context, queue *notificationDeliveryQueue, first notificationDelivery, window time.Duration) []notificationDelivery {
	batch := []notificationDelivery{first}
	batch = append(batch, queue.drainImmediate(maxToastBatch-len(batch))...)
	if window <= 0 || queue.isClosed() || len(batch) >= maxToastBatch {
		return batch
	}
	if q.waiter != nil {
		waitCtx, cancel := context.WithCancel(ctx)
		defer cancel()
		done := make(chan struct{})
		go func() {
			defer close(done)
			_ = q.waiter.Wait(waitCtx, window)
		}()
		for len(batch) < maxToastBatch {
			if queue.isClosed() {
				cancel()
				<-done
				break
			}
			select {
			case <-ctx.Done():
				cancel()
				<-done
				return batch
			case <-done:
				batch = append(batch, queue.drainImmediate(maxToastBatch-len(batch))...)
				return batch
			case <-queue.ready:
				batch = append(batch, queue.drainImmediate(maxToastBatch-len(batch))...)
			}
		}
		cancel()
		<-done
		batch = append(batch, queue.drainImmediate(maxToastBatch-len(batch))...)
		return batch
	}
	timer := time.NewTimer(window)
	defer timer.Stop()
	for len(batch) < maxToastBatch && !queue.isClosed() {
		select {
		case <-ctx.Done():
			return batch
		case <-timer.C:
			batch = append(batch, queue.drainImmediate(maxToastBatch-len(batch))...)
			return batch
		case <-queue.ready:
			batch = append(batch, queue.drainImmediate(maxToastBatch-len(batch))...)
		}
	}
	batch = append(batch, queue.drainImmediate(maxToastBatch-len(batch))...)
	return batch
}

// runToastDelivery processes a desktop toast channel on a single worker lane so multiple alerts never
// spawn concurrent PowerShell helpers or fire overlapping notification chimes.
func (q *notificationQueue) runToastDelivery(ctx context.Context, queue *notificationDeliveryQueue) {
	var lastAudible time.Time
	for {
		first, ok := queue.next(ctx)
		if !ok {
			return
		}
		window := first.notifier.EffectiveBatchWindow()
		if _, live, ok := q.prepareDelivery(ctx, first.job, first.notifier); ok {
			window = live.EffectiveBatchWindow()
		}
		raw := q.collectToastBatch(ctx, queue, first, window)
		if ctx.Err() != nil {
			for _, item := range raw {
				q.completeDeliveryBatch(item, false)
				queue.done(item)
			}
			return
		}
		now := q.now()
		var candidates []readyToastItem
		for _, item := range raw {
			job, channel, matched := q.prepareDelivery(ctx, item.job, item.notifier)
			if !matched {
				q.completeDeliveryBatch(item, false)
				queue.done(item)
				continue
			}
			if policy, ok := q.store.(rules.NotificationPolicy); ok {
				decision, err := q.readDecision(ctx, policy, job.input.Alert)
				if err != nil {
					q.logger.Error("Notification policy unavailable; retaining durable event", "alert", job.input.Alert.ID)
					q.completeDeliveryBatch(item, true)
					queue.done(item)
					continue
				}
				if decision.Suppressed != "" {
					q.completeDeliveryBatch(item, true)
					queue.done(item)
					continue
				}
				if decision.Digest {
					job.frozen = nil
					job.input.Alert.Flapping = true
					q.fillDigest(ctx, &job.input)
					job.input.Detail = "10 分钟内触发超过 3 次，已合并后续变化；连续稳定 10 分钟后恢复普通通知"
				}
			}
			if reason, skip := channelSkipReason(channel, job.input.Alert, now); skip {
				q.recordChannelSkip(ctx, job.input.Alert, channel, reason)
				q.completeDeliveryBatch(item, true)
				queue.done(item)
				continue
			}
			candidates = append(candidates, readyToastItem{item: item, job: job, channel: channel})
		}
		if len(candidates) == 0 {
			continue
		}

		// Cancel transient firing+resolved transitions of the exact same alert inside one batch window,
		// excluding renotify reminders so a long-firing alert's recovery toast is never swallowed.
		hasFiring := map[string]bool{}
		hasResolved := map[string]bool{}
		for _, c := range candidates {
			if c.job.input.Alert.State == rules.StateFiring && !strings.HasPrefix(c.job.input.Alert.NotificationKey, "renotify:") {
				hasFiring[c.job.input.Alert.ID] = true
			} else if c.job.input.Alert.State == rules.StateResolved {
				hasResolved[c.job.input.Alert.ID] = true
			}
		}
		var active []readyToastItem
		for _, c := range candidates {
			id := c.job.input.Alert.ID
			if hasFiring[id] && hasResolved[id] {
				q.recordChannelSkip(ctx, c.job.input.Alert, c.channel, "通知合并窗口内已恢复")
				q.completeDeliveryBatch(c.item, true)
				queue.done(c.item)
				continue
			}
			active = append(active, c)
		}
		if len(active) == 0 {
			continue
		}

		channel := active[len(active)-1].channel
		soundMode := channel.EffectiveSound()
		cooldown := channel.EffectiveSoundCooldown()
		inCooldown := !lastAudible.IsZero() && cooldown > 0 && now.Sub(lastAudible) < cooldown

		allQuiet := true
		allHistorical := true
		hasAudibleCandidate := false
		for _, c := range active {
			if !quietHoursSilent(c.channel, c.job.input.Alert, now) {
				allQuiet = false
			}
			if !c.job.historical {
				allHistorical = false
			}
			a := c.job.input.Alert
			if a.State == rules.StateFiring && (a.Severity == "critical" || a.Severity == "warning") && !strings.HasPrefix(a.NotificationKey, "renotify:") && !c.job.historical && !quietHoursSilent(c.channel, a, now) {
				hasAudibleCandidate = true
			}
		}

		var toast notify.Toast
		if len(active) == 1 {
			toast = toastContent(active[0].job.input)
		} else {
			inputs := make([]cards.Input, len(active))
			dashboardURL := ""
			for i, c := range active {
				inputs[i] = c.job.input
				if dashboardURL == "" && c.job.input.DashboardURL != "" {
					dashboardURL = c.job.input.DashboardURL
				}
			}
			toast = toastSummaryContent(inputs, dashboardURL, !hasAudibleCandidate, now)
		}

		switch soundMode {
		case "silent":
			toast.Silent = true
		case "always":
			toast.Silent = allQuiet
		default: // auto
			toast.Silent = !hasAudibleCandidate || inCooldown || allQuiet || allHistorical
		}
		if allQuiet {
			toast.SuppressPopup = true
		}

		if q.allow != nil {
			allowed, allowErr := q.allow(ctx)
			if allowErr != nil || !allowed {
				for _, c := range active {
					q.recordChannelSkip(ctx, c.job.input.Alert, c.channel, "通知当前已暂停")
					q.completeDeliveryBatch(c.item, true)
					queue.done(c.item)
				}
				continue
			}
		}

		result, err := q.toast.Show(ctx, toast)
		if err == nil && !result.Skipped && !toast.Silent {
			lastAudible = now
		}

		auditTimeout := max(5*time.Second, time.Duration(len(active))*250*time.Millisecond)
		auditCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), auditTimeout)
		ts := q.now().UTC().UnixMilli()
		for _, c := range active {
			attempt := notify.Attempt{
				ID:         rand.Text(),
				AlertID:    c.job.input.Alert.ID,
				State:      c.job.input.Alert.State,
				EventKey:   c.job.input.Alert.NotificationKey,
				NotifierID: c.channel.ID,
				TS:         ts,
				OK:         err == nil && !result.Skipped,
				Skipped:    err == nil && result.Skipped,
			}
			if err != nil {
				attempt.Error = "Windows 通知提交失败，请检查登录会话和通知设置"
			} else if result.Skipped {
				attempt.Error = result.Reason
			}
			if auditErr := q.store.RecordNotification(auditCtx, attempt); auditErr != nil {
				q.logger.Error("Failed to record Windows notification audit", "notifier", c.channel.ID, "alert", c.job.input.Alert.ID)
			}
			if err != nil {
				q.logger.Error("Alert notification failed", "notifier", c.channel.ID, "alert", c.job.input.Alert.ID)
			}
			q.completeDeliveryBatch(c.item, true)
			queue.done(c.item)
		}
		cancel()
	}
}
