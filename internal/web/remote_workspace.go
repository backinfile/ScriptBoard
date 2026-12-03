package web

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/gorilla/websocket"
	"scriptboard/internal/identity"
	rw "scriptboard/internal/remoteworkspace"
)

func (a *App) workspaceRoutes(m *declaredRouteMux) {
	for _, path := range []string{"/remote/hosts", "/remote/forwards", "/remote/monitor", "/remote/databases"} {
		m.Handle("GET "+path, a.requirePermission(identity.PermissionManageOperations, http.HandlerFunc(a.workspacePage)))
	}
	m.Handle("GET /remote/overview", a.requirePermission(identity.PermissionManageOperations, http.HandlerFunc(a.remoteOverview)))
	m.Handle("GET /remote/download", a.requirePermission(identity.PermissionManageOperations, http.HandlerFunc(a.workspaceDownload)))
	m.Handle("POST /remote/upload/{id}", a.requirePermission(identity.PermissionManageOperations, http.HandlerFunc(a.workspaceUpload)))
	m.Handle("POST /remote/copy", a.requirePermission(identity.PermissionManageOperations, http.HandlerFunc(a.workspaceCopy)))
	m.Handle("POST /remote/api", a.requirePermission(identity.PermissionManageOperations, http.HandlerFunc(a.workspaceAPI)))
	m.Handle("POST /remote/database-config", a.requireStepUp(identity.PermissionManageDatabases, http.HandlerFunc(a.workspaceAPI)))
	m.Handle("POST /remote/access", a.requirePermission(identity.PermissionManageOperations, http.HandlerFunc(a.workspaceAccess)))
	m.Handle("GET /remote/terminal", a.requirePermission(identity.PermissionManageOperations, http.HandlerFunc(a.workspaceTerminal)))
	m.Public("GET /remote/client", a.workspaceClient)
	for name, body := range map[string]string{"xterm.js": xtermJS, "xterm.css": xtermCSS, "addon-fit.js": fitJS, "addon-search.js": searchJS} {
		mime := "text/javascript"
		if strings.HasSuffix(name, ".css") {
			mime = "text/css"
		}
		m.Public("GET /assets/remote/"+name, func(w http.ResponseWriter, r *http.Request) { serveWebAsset(w, r, mime, body) })
	}
	for name, body := range map[string]string{"terminals": remoteTerminalsJS, "files": remoteFilesJS, "services": remoteServicesJS} {
		m.Public("GET /assets/remote/"+name+".js", func(w http.ResponseWriter, r *http.Request) { serveWebAsset(w, r, "text/javascript", body) })
	}
	m.Public("GET /assets/remote/workspace.js", func(w http.ResponseWriter, r *http.Request) {
		serveWebAsset(w, r, "text/javascript", remoteWorkspaceJS)
	})
}

var remoteWorkspaceTemplate = mustWebTemplate("remote-workspace")

func (a *App) workspacePage(w http.ResponseWriter, r *http.Request) {
	current := r.Context().Value(sessionContextKey).(session)
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	_ = remoteWorkspaceTemplate.Execute(w, struct {
		Locale          webLocale
		CSRFToken, View string
	}{resolveWebLocale(r), current.csrfToken, strings.TrimPrefix(r.URL.Path, "/remote/")})
}
func (a *App) workspaceCall(ctx context.Context, current session, v rw.Request) (json.RawMessage, error) {
	if a.remoteLocal != nil {
		return a.remoteLocal.Call(ctx, current.userID, v)
	}
	return a.memoryBroker.Workspace(ctx, current.rawToken, v)
}
func (a *App) workspaceAPI(w http.ResponseWriter, r *http.Request) {
	if !validSessionCSRFValue(r, r.Header.Get("X-CSRF-Token")) {
		http.Error(w, "invalid CSRF token", 403)
		return
	}
	var v rw.Request
	if e := json.NewDecoder(r.Body).Decode(&v); e != nil {
		http.Error(w, "invalid request", 400)
		return
	}
	privileged := v.Action == "db.save" || v.Action == "db.link" || v.Action == "db.delete"
	if privileged != (r.URL.Path == "/remote/database-config") {
		http.Error(w, "invalid operation for endpoint", 403)
		return
	}
	current := r.Context().Value(sessionContextKey).(session)
	data, e := a.workspaceCall(r.Context(), current, v)
	if e != nil {
		if errors.Is(e, rw.ErrCommitUnknown) {
			writeApplicationJSONError(w, http.StatusBadGateway, "commit_unknown", e.Error())
		} else if errors.Is(e, rw.ErrFileChanged) {
			writeApplicationJSONError(w, http.StatusConflict, "file_changed", e.Error())
		} else {
			writeApplicationJSONError(w, http.StatusBadRequest, "workspace_failed", e.Error())
		}
		return
	}
	switch v.Action {
	case "identity.rename", "identity.replace":
		a.recordAuditForRequest(r, "remote_"+v.Action, v.Identity.ID, "succeeded")
	case "host.save", "host.delete", "identity.save", "identity.delete", "terminal.open", "rule.start", "rule.stop", "rule.delete", "rule.save", "file.commit", "file.delete", "file.move", "monitor.control", "db.save", "db.link", "db.delete":
		a.recordAuditForRequest(r, "remote_"+v.Action, v.HostID+v.ID, "succeeded")
	}
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Content-Type", "application/json")
	_, _ = w.Write(data)
}

var remoteUpgrade = websocket.Upgrader{ReadBufferSize: 8192, WriteBufferSize: 16384}

func (a *App) workspaceTerminal(w http.ResponseWriter, r *http.Request) {
	id := r.URL.Query().Get("id")
	if id == "" || !websocket.IsWebSocketUpgrade(r) {
		http.Error(w, "terminal session required", 400)
		return
	}
	current := r.Context().Value(sessionContextKey).(session)
	ws, e := remoteUpgrade.Upgrade(w, r, nil)
	if e != nil {
		return
	}
	defer ws.Close()
	ws.SetReadLimit(256 << 10)
	ctx, cancel := context.WithCancel(r.Context())
	defer cancel()
	stop := context.AfterFunc(ctx, func() { ws.Close() })
	defer stop()
	go func() {
		defer cancel()
		for {
			var in struct {
				Type, Text string
				Rows, Cols int
			}
			if ws.ReadJSON(&in) != nil {
				return
			}
			v := rw.Request{ID: id}
			switch in.Type {
			case "input":
				v.Action = "terminal.input"
				v.Data = []byte(in.Text)
			case "resize":
				v.Action = "terminal.resize"
				v.Cols = in.Cols
				v.Rows = in.Rows
			default:
				return
			}
			if _, e := a.workspaceCall(ctx, current, v); e != nil {
				return
			}
		}
	}()
	offset, _ := strconv.ParseInt(r.URL.Query().Get("offset"), 10, 64)
	for ctx.Err() == nil {
		raw, e := a.workspaceCall(ctx, current, rw.Request{Action: "terminal.read", ID: id, Offset: offset})
		if e != nil {
			return
		}
		var out struct {
			Offset, Next int64
			Ended        bool
		}
		if json.Unmarshal(raw, &out) != nil {
			return
		}
		if out.Next > out.Offset || out.Ended || offset != out.Offset {
			_ = ws.SetWriteDeadline(time.Now().Add(12 * time.Second))
			if ws.WriteMessage(websocket.TextMessage, raw) != nil {
				return
			}
		}
		offset = out.Next
		if out.Ended {
			return
		}
	}
}
func (a *App) openRule(ctx context.Context, current session, key, runID string) (net.Conn, error) {
	if a.remoteLocal != nil {
		return a.remoteLocal.OpenRule(ctx, key, runID)
	}
	if a.memoryBroker == nil {
		return nil, errors.New("Broker unavailable")
	}
	return a.memoryBroker.OpenWorkspaceRule(ctx, current.rawToken, key, runID)
}
func relaySocket(ctx context.Context, ws *websocket.Conn, c net.Conn) {
	defer c.Close()
	defer ws.Close()
	stop := context.AfterFunc(ctx, func() { c.Close(); ws.Close() })
	defer stop()
	ws.SetReadLimit(256 << 10)
	go func() {
		defer c.Close()
		for {
			kind, reader, e := ws.NextReader()
			if e != nil || kind != websocket.BinaryMessage {
				return
			}
			if _, e = io.Copy(c, reader); e != nil {
				return
			}
		}
	}()
	buf := make([]byte, 32<<10)
	for {
		n, e := c.Read(buf)
		if n > 0 {
			_ = ws.SetWriteDeadline(time.Now().Add(15 * time.Second))
			if ws.WriteMessage(websocket.BinaryMessage, buf[:n]) != nil {
				return
			}
		}
		if e != nil {
			return
		}
	}
}
