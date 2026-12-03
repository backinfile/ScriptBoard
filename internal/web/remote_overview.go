package web

import (
	"encoding/json"
	"net/http"
	rw "scriptboard/internal/remoteworkspace"
)

type remoteNode struct {
	ID, Name, Alert string
	Metric          rw.Metric
}

func (a *App) remoteOverview(w http.ResponseWriter, r *http.Request) {
	user := r.Context().Value(sessionContextKey).(session)
	b, e := a.workspaceCall(r.Context(), user, rw.Request{Action: "monitor.summary"})
	if e != nil {
		http.Error(w, e.Error(), 503)
		return
	}
	var samples map[string]rw.MonitorView
	if json.Unmarshal(b, &samples) != nil {
		http.Error(w, "invalid monitor snapshot", 503)
		return
	}
	rows, e := a.db.QueryContext(r.Context(), "SELECT id,name FROM remote_hosts WHERE disabled=0 ORDER BY name")
	if e != nil {
		http.Error(w, e.Error(), 500)
		return
	}
	defer rows.Close()
	items := []remoteNode{}
	for rows.Next() {
		var n remoteNode
		if rows.Scan(&n.ID, &n.Name) != nil {
			return
		}
		s := samples[n.ID]
		if !s.Options.Enabled {
			continue
		}
		n.Alert = s.Alert
		if len(s.History) > 0 {
			n.Metric = s.History[len(s.History)-1]
		}
		items = append(items, n)
	}
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(items)
}
