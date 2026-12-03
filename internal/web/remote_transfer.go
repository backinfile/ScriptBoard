package web

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"time"

	rw "scriptboard/internal/remoteworkspace"
)

func (a *App) transferFile(ctx context.Context, current session, r rw.Request, src io.Reader, dst io.Writer, progress func(int64) error) error {
	if a.remoteLocal != nil {
		return a.remoteLocal.TransferFile(ctx, current.userID, r, src, dst, progress)
	}
	err := a.memoryBroker.TransferFile(ctx, current.rawToken, r, src, dst, progress)
	if !errors.Is(err, errors.ErrUnsupported) {
		return err
	}
	// Old Broker rejected the stream before the data handshake. Use its existing handles.
	var offset int64
	buf := make([]byte, rw.FileBlockSize)
	for {
		var data []byte
		var ended bool
		if r.Action == "upload" {
			n, e := src.Read(buf)
			if e != nil && e != io.EOF {
				return e
			}
			ended = e == io.EOF
			data = buf[:n]
		} else {
			raw, e := a.workspaceCall(ctx, current, rw.Request{Action: "file.read", ID: r.ID, Offset: offset})
			if e != nil {
				return e
			}
			var part rw.Output
			if e = json.Unmarshal(raw, &part); e != nil {
				return e
			}
			ended = part.Ended
			data = part.Data
		}
		if len(data) > 0 {
			if r.Action == "download" {
				if _, e := dst.Write(data); e != nil {
					return e
				}
			} else {
				key := r.ID
				if r.Action == "copy" {
					key = r.To
				}
				if _, e := a.workspaceCall(ctx, current, rw.Request{Action: "file.chunk", ID: key, Offset: offset, Data: data}); e != nil {
					return e
				}
			}
			offset += int64(len(data))
			if progress != nil {
				if e := progress(offset); e != nil {
					return e
				}
			}
		}
		if ended {
			if r.Action != "download" && r.Offset >= 0 && offset != r.Offset {
				return errors.New("file stream length changed")
			}
			return nil
		}
	}
}

func (a *App) cancelFailedUpload(ctx context.Context, current session, id string) {
	cleanup, cancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
	defer cancel()
	_, _ = a.workspaceCall(cleanup, current, rw.Request{Action: "file.cancel", ID: id})
}

func (a *App) workspaceUpload(w http.ResponseWriter, r *http.Request) {
	if !validSessionCSRFValue(r, r.Header.Get("X-CSRF-Token")) {
		http.Error(w, "invalid CSRF token", 403)
		return
	}
	if r.Header.Get("Content-Type") != "application/octet-stream" {
		http.Error(w, "expected binary upload", 415)
		return
	}
	current := r.Context().Value(sessionContextKey).(session)
	err := a.transferFile(r.Context(), current, rw.Request{Action: "upload", ID: r.PathValue("id"), Offset: r.ContentLength}, r.Body, nil, nil)
	if err != nil {
		a.cancelFailedUpload(r.Context(), current, r.PathValue("id"))
		writeApplicationJSONError(w, 400, "workspace_failed", err.Error())
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(http.StatusNoContent)
}

func (a *App) workspaceCopy(w http.ResponseWriter, r *http.Request) {
	if !validSessionCSRFValue(r, r.Header.Get("X-CSRF-Token")) {
		http.Error(w, "invalid CSRF token", 403)
		return
	}
	var transfer struct {
		Source, Target string
		Size           int64
	}
	if err := json.NewDecoder(r.Body).Decode(&transfer); err != nil || transfer.Size < 0 {
		http.Error(w, "invalid copy request", 400)
		return
	}
	current := r.Context().Value(sessionContextKey).(session)
	w.Header().Set("Content-Type", "application/x-ndjson")
	w.Header().Set("Cache-Control", "no-store")
	type event struct {
		Bytes int64
		Done  bool
		Error string `json:",omitempty"`
	}
	send := func(v event) error {
		if err := json.NewEncoder(w).Encode(v); err != nil {
			return err
		}
		return http.NewResponseController(w).Flush()
	}
	err := a.transferFile(r.Context(), current, rw.Request{Action: "copy", ID: transfer.Source, To: transfer.Target, Offset: transfer.Size}, nil, nil, func(n int64) error { return send(event{Bytes: n}) })
	if err != nil {
		a.cancelFailedUpload(r.Context(), current, transfer.Target)
		_ = send(event{Error: err.Error()})
		return
	}
	_ = send(event{Done: true, Bytes: transfer.Size})
}
