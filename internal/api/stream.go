// Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor

package api

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

type LiveEvent struct {
	ID    uint64
	Name  string
	Data  json.RawMessage
	frame []byte
}

func formatSSEFrame(id uint64, name string, data []byte) []byte {
	buf := make([]byte, 0, len(name)+len(data)+32)
	buf = append(buf, "id: "...)
	buf = strconv.AppendUint(buf, id, 10)
	buf = append(buf, "\nevent: "...)
	buf = append(buf, name...)
	buf = append(buf, "\ndata: "...)
	buf = append(buf, data...)
	buf = append(buf, "\n\n"...)
	return buf
}

type brokerClient struct {
	board       bool
	wantSamples bool
	guest       bool
}

type Broker struct {
	mu                  sync.Mutex
	next                uint64
	closed              bool
	clients             map[chan LiveEvent]brokerClient
	sampleSubscribers   int
	nonGuestSubscribers int
	sampleSubCount      atomic.Int32
	stateSeq            atomic.Uint64
	board               chan LiveEvent
	launchUntil         time.Time
	pending             LiveEvent
}

// HasSampleSubscribers reports whether at least one SSE client wants high-frequency sample events.
func (b *Broker) HasSampleSubscribers() bool { return b.sampleSubCount.Load() > 0 }

// StateVersion increments on every non-sample state event (target, alert, pause, dashboard, etc.)
// so short-TTL backend caches invalidate immediately on live state transitions.
func (b *Broker) StateVersion() uint64 { return b.stateSeq.Load() }

func NewBroker() *Broker { return &Broker{clients: map[chan LiveEvent]brokerClient{}} }

func guestAllowedEvent(name string) bool {
	switch name {
	case "target", "alert", "pause", "dashboard", "cloudSync":
		return true
	}
	return false
}

func (b *Broker) removeClientLocked(client chan LiveEvent) {
	info, exists := b.clients[client]
	if !exists {
		return
	}
	delete(b.clients, client)
	if info.wantSamples {
		b.sampleSubscribers--
		b.sampleSubCount.Store(int32(b.sampleSubscribers))
	}
	if !info.guest {
		b.nonGuestSubscribers--
	}
	if b.board == client {
		b.board = nil
	}
	close(client)
}

func (b *Broker) Publish(name string, value any) error {
	if name != "target" && name != "alert" && name != "sample" && name != "dashboard" && name != "pause" && name != "ruleErrors" && name != "cardAction" && name != "reveal" && name != "lang" && name != "appearance" && name != "cloudSync" {
		return fmt.Errorf("实时事件类型必须为 target、alert、sample、dashboard、pause、ruleErrors、cardAction、reveal、lang、appearance 或 cloudSync")
	}
	if name != "sample" {
		b.stateSeq.Add(1)
	}
	b.mu.Lock()
	if b.closed {
		b.mu.Unlock()
		return fmt.Errorf("实时事件服务已关闭")
	}
	if len(b.clients) == 0 {
		b.mu.Unlock()
		return nil
	}
	if name == "sample" && b.sampleSubscribers == 0 {
		b.mu.Unlock()
		return nil
	}
	guestAllowed := guestAllowedEvent(name)
	if !guestAllowed && b.nonGuestSubscribers == 0 {
		b.mu.Unlock()
		return nil
	}
	b.mu.Unlock()

	var data []byte
	if raw, ok := value.(json.RawMessage); ok && len(raw) > 0 && bytes.IndexByte(raw, '\n') < 0 && bytes.IndexByte(raw, '\r') < 0 {
		data = raw
	} else {
		var err error
		data, err = json.Marshal(value)
		if err != nil {
			return fmt.Errorf("编码实时事件失败：%w", err)
		}
	}
	if len(data) > MaxRequestBody {
		return fmt.Errorf("实时事件超过 1 MiB")
	}
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.closed {
		return fmt.Errorf("实时事件服务已关闭")
	}
	if len(b.clients) == 0 || (name == "sample" && b.sampleSubscribers == 0) || (!guestAllowed && b.nonGuestSubscribers == 0) {
		return nil
	}
	b.next++
	event := LiveEvent{ID: b.next, Name: name, Data: data}
	if b.nonGuestSubscribers > 0 {
		event.frame = formatSSEFrame(b.next, name, data)
	}
	for client, info := range b.clients {
		if name == "sample" && !info.wantSamples {
			continue
		}
		if info.guest && !guestAllowed {
			continue
		}
		select {
		case client <- event:
		default:
			if name == "sample" {
				// Drop high-frequency sample frames for slow readers instead of forcing a full reconnect.
				continue
			}
			b.removeClientLocked(client)
		}
	}
	return nil
}

func (b *Broker) subscribe(board bool, now time.Time) (<-chan LiveEvent, func()) {
	return b.subscribeOptions(brokerClient{board: board, wantSamples: true}, now)
}

func (b *Broker) subscribeOptions(info brokerClient, now time.Time) (<-chan LiveEvent, func()) {
	if info.guest {
		info.wantSamples = false
	}
	b.mu.Lock()
	defer b.mu.Unlock()
	client := make(chan LiveEvent, 64)
	if b.closed {
		close(client)
	} else {
		b.clients[client] = info
		if info.wantSamples {
			b.sampleSubscribers++
			b.sampleSubCount.Store(int32(b.sampleSubscribers))
		}
		if !info.guest {
			b.nonGuestSubscribers++
		}
		if info.board {
			b.board = client
			if now.Before(b.launchUntil) && b.pending.Name != "" {
				client <- b.pending
			}
			b.launchUntil, b.pending = time.Time{}, LiveEvent{}
		}
	}
	return client, func() {
		b.mu.Lock()
		defer b.mu.Unlock()
		b.removeClientLocked(client)
	}
}

// ResetStreams closes all active SSE subscriber channels without shutting down the broker,
// allowing an HTTP listener rebind to drain cleanly while clients reconnect automatically.
func (b *Broker) ResetStreams() {
	b.mu.Lock()
	defer b.mu.Unlock()
	b.board = nil
	b.sampleSubscribers = 0
	b.sampleSubCount.Store(0)
	b.nonGuestSubscribers = 0
	for client := range b.clients {
		delete(b.clients, client)
		close(client)
	}
}

func (b *Broker) Close() {
	b.mu.Lock()
	defer b.mu.Unlock()
	b.closed = true
	b.board = nil
	b.sampleSubscribers = 0
	b.sampleSubCount.Store(0)
	b.nonGuestSubscribers = 0
	for client := range b.clients {
		delete(b.clients, client)
		close(client)
	}
}

type StreamTicker interface {
	C() <-chan time.Time
	Stop()
}
type StreamClock interface {
	NewTicker(time.Duration) StreamTicker
}
type nativeStreamClock struct{}
type nativeStreamTicker struct{ *time.Ticker }

func (nativeStreamClock) NewTicker(d time.Duration) StreamTicker {
	return nativeStreamTicker{time.NewTicker(d)}
}
func (t nativeStreamTicker) C() <-chan time.Time { return t.Ticker.C }

var guestRefreshCoalesce = 250 * time.Millisecond

func (s *Server) stream(w http.ResponseWriter, r *http.Request) {
	flusher, ok := w.(http.Flusher)
	if !ok {
		writeError(w, 500, "stream_unavailable", "HTTP 连接不支持实时推送")
		return
	}
	local := localRequest(r)
	principal, _ := CurrentPrincipal(r.Context())
	if principal.Guest || principal.LANFull {
		if ip, ok := lanVisitorRequest(r); ok {
			defer s.options.Auth.EnterGuestStream(ip)()
		}
	}
	samplesParam := strings.TrimSpace(r.URL.Query().Get("samples"))
	wantSamples := !principal.Guest && samplesParam != "0" && !strings.EqualFold(samplesParam, "false")
	events, unsubscribe := s.options.Broker.subscribeOptions(brokerClient{
		board:       local && r.Header.Get("X-Lgmon-Page") == "board",
		wantSamples: wantSamples,
		guest:       principal.Guest,
	}, s.options.Now())
	defer unsubscribe()
	// Only pages opened on this computer follow a reveal: a colleague viewing over the LAN must not be moved.
	w.Header().Set("Content-Type", "text/event-stream; charset=utf-8")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("X-Accel-Buffering", "no")
	w.Header().Set("Cache-Control", "no-store")
	ticker := s.options.StreamClock.NewTicker(15 * time.Second)
	defer ticker.Stop()
	rc := http.NewResponseController(w)
	sendBytes := func(value []byte) bool {
		// A slow reader must release its handler instead of holding shutdown open.
		_ = rc.SetWriteDeadline(s.options.Now().Add(10 * time.Second))
		if _, err := w.Write(value); err != nil {
			return false
		}
		flusher.Flush()
		return true
	}
	if !sendBytes(sseConnectedFrame) {
		return
	}

	var lanGen uint64
	if principal.LANFull {
		lanGen = s.options.Auth.lanKeyGen.Load()
	}
	checkLANFull := func() bool {
		if !principal.LANFull {
			return true
		}
		if s.options.Auth.lanSessionFastValid(lanGen, s.options.Now()) {
			return true
		}
		_, valid, err := s.options.Auth.authenticate(r)
		if err != nil || !valid {
			return false
		}
		lanGen = s.options.Auth.lanKeyGen.Load()
		return true
	}

	var guestTimer *time.Timer
	var guestTimerC <-chan time.Time
	guestPending := false
	stopGuestTimer := func() {
		if guestTimer != nil {
			if !guestTimer.Stop() {
				select {
				case <-guestTimer.C:
				default:
				}
			}
			guestTimer = nil
			guestTimerC = nil
		}
		guestPending = false
	}
	defer stopGuestTimer()

	appendFrame := func(buf *bytes.Buffer, event LiveEvent) {
		if (event.Name == "reveal" || event.Name == "appearance" || event.Name == "lang") && !local {
			return
		}
		if event.Name == "sample" && !wantSamples {
			return
		}
		frame := event.frame
		if len(frame) == 0 {
			frame = formatSSEFrame(event.ID, event.Name, event.Data)
		}
		_, _ = buf.Write(frame)
	}

	for {
		select {
		case <-r.Context().Done():
			return
		case <-ticker.C():
			if s.options.Auth.CheckHost(r) != nil {
				return
			}
			_, found, err := s.options.Auth.authenticate(r)
			if err != nil || !found || !sendBytes(sseHeartbeatFrame) {
				return
			}
			if principal.LANFull {
				lanGen = s.options.Auth.lanKeyGen.Load()
			}
		case <-guestTimerC:
			guestTimer = nil
			guestTimerC = nil
			guestPending = false
			if !sendBytes(sseGuestRefreshFrame) {
				return
			}
		case event, ok := <-events:
			if !ok {
				stopGuestTimer()
				sendBytes(sseResetFrame)
				return
			}
			if !checkLANFull() {
				return
			}
			if principal.Guest {
				if guestAllowedEvent(event.Name) && !guestPending {
					guestPending = true
					guestTimer = time.NewTimer(guestRefreshCoalesce)
					guestTimerC = guestTimer.C
				}
				// Drain any already-queued guest events without arming extra timers.
			guestDrain:
				for {
					select {
					case next, open := <-events:
						if !open {
							stopGuestTimer()
							sendBytes(sseResetFrame)
							return
						}
						if guestAllowedEvent(next.Name) && !guestPending {
							guestPending = true
							guestTimer = time.NewTimer(guestRefreshCoalesce)
							guestTimerC = guestTimer.C
						}
					default:
						break guestDrain
					}
				}
				continue
			}

			buf := getAPIBuf()
			appendFrame(buf, event)
			closed := false
		drain:
			for range 64 {
				select {
				case next, open := <-events:
					if !open {
						closed = true
						break drain
					}
					appendFrame(buf, next)
				default:
					break drain
				}
			}
			okWrite := true
			if buf.Len() > 0 {
				okWrite = sendBytes(buf.Bytes())
			}
			putAPIBuf(buf)
			if !okWrite {
				return
			}
			if closed {
				sendBytes(sseResetFrame)
				return
			}
		}
	}
}

var (
	sseConnectedFrame    = []byte(": connected\n\n")
	sseHeartbeatFrame    = []byte(": heartbeat\n\n")
	sseResetFrame        = []byte("event: reset\ndata: {\"message\":\"请重新读取当前快照\"}\n\n")
	sseGuestRefreshFrame = []byte("event: refresh\ndata: {}\n\n")
)
