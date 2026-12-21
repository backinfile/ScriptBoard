package web

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"path/filepath"
	"strconv"
	"sync"
	"time"

	"scriptboard/internal/auditlog"
	"scriptboard/internal/securityevents"
)

type browserNotification struct {
	sequence int64
	Kind     string `json:"kind"`
	ID       string `json:"id"`
	State    string `json:"state"`
	Name     string `json:"name"`
}

// Keep a short reconnect window independent of the audit log. Slow browsers
// never block a commit, and the stream exposes only observable resources.
type browserNotificationFeed struct {
	mu      sync.Mutex
	last    int64
	recent  []browserNotification
	changed chan struct{}
}

func (f *browserNotificationFeed) publish(event auditlog.CommittedEvent) {
	n := securityevents.NotificationFor(event)
	if n == nil || n.ResourceID == "" {
		return
	}
	var kind string
	switch n.Template {
	case "run-result-v1":
		kind = "run"
	case "website-monitor-result-v1":
		kind = "website"
	default:
		return
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	f.last++
	f.recent = append(f.recent, browserNotification{sequence: f.last, Kind: kind, ID: n.ResourceID, State: n.State})
	if len(f.recent) > 64 {
		f.recent = f.recent[1:]
	}
	if f.changed != nil {
		close(f.changed)
		f.changed = nil
	}
}

func (f *browserNotificationFeed) read(after int64) ([]browserNotification, int64, <-chan struct{}) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.changed == nil {
		f.changed = make(chan struct{})
	}
	if after < 0 || after > f.last {
		after = f.last
	}
	count := min(f.last-after, int64(len(f.recent)))
	// Published entries are immutable. Each reader fills in names on its own copy.
	return f.recent[int64(len(f.recent))-count:], f.last, f.changed
}

func (a *App) browserNotificationName(ctx context.Context, n browserNotification) string {
	var name string
	if n.Kind == "run" {
		var path string
		err := a.db.QueryRowContext(ctx, `SELECT script_path, CASE WHEN source_type IN
			('admin/quick-run', 'admin/schedule-now', 'scheduler') THEN source_name ELSE '' END
			FROM runs WHERE id = ?`, n.ID).Scan(&path, &name)
		if err == nil && name == "" {
			name = filepath.Base(path)
		}
	} else {
		_ = a.db.QueryRowContext(ctx, "SELECT name FROM website_monitors WHERE id = ? AND deleted_at IS NULL", n.ID).Scan(&name)
	}
	if name == "" {
		return n.ID
	}
	return name
}

func (a *App) browserNotificationEvents(w http.ResponseWriter, r *http.Request) {
	current := r.Context().Value(sessionContextKey).(session)
	if r.URL.Query().Get("user") != current.userID {
		// An older tab must not reconnect using another account's session.
		w.WriteHeader(http.StatusNoContent)
		return
	}
	flusher, ok := w.(http.Flusher)
	if !ok {
		http.Error(w, "Streaming unavailable", http.StatusInternalServerError)
		return
	}
	cursor := r.Header.Get("Last-Event-ID")
	if cursor == "" {
		cursor = r.URL.Query().Get("after")
	}
	after, err := strconv.ParseInt(cursor, 10, 64)
	if err != nil {
		after = -1
	}
	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Accel-Buffering", "no")
	heartbeat := time.NewTicker(20 * time.Second)
	defer heartbeat.Stop()
	for {
		pending, last, changed := a.browserNotifications.read(after)
		if len(pending) == 0 {
			if _, err := fmt.Fprintf(w, "id: %d\nevent: ready\ndata: {}\n\n", last); err != nil {
				return
			}
		}
		for _, item := range pending {
			item.Name = a.browserNotificationName(r.Context(), item)
			data, _ := json.Marshal(item)
			if _, err := fmt.Fprintf(w, "id: %d\ndata: %s\n\n", item.sequence, data); err != nil {
				return
			}
		}
		flusher.Flush()
		after = last
		select {
		case <-r.Context().Done():
			return
		case <-changed:
		case <-heartbeat.C:
		}
		if _, _, ok := a.loadSession(r); !ok {
			return
		}
	}
}

type notificationsPageData struct {
	Locale             webLocale
	SettingsNavigation settingsNavigationData
	Status             securityevents.Status
	Error              string
}

func (a *App) notificationsPage(response http.ResponseWriter, request *http.Request) {
	current := request.Context().Value(sessionContextKey).(session)
	locale := resolveWebLocale(request)
	data := notificationsPageData{Locale: locale, SettingsNavigation: newSettingsNavigation(current, locale, "notifications")}
	if a.securityEvents == nil {
		data.Error = "Security event status is temporarily unavailable"
	} else if status, err := a.securityEvents.Status(); err != nil {
		data.Error = "Security event status is temporarily unavailable"
	} else {
		data.Status = status
	}
	response.Header().Set("Cache-Control", "no-store")
	response.Header().Set("Content-Type", "text/html; charset=utf-8")
	if err := notificationsTemplate.Execute(response, data); err != nil {
		http.Error(response, err.Error(), http.StatusInternalServerError)
	}
}
