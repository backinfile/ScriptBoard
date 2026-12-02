package web

import (
	"archive/zip"
	"context"
	"encoding/json"
	"errors"
	"io"
	"mime"
	"net/http"
	"path"
	"strings"
	"time"

	rw "scriptboard/internal/remoteworkspace"
)

type downloadWriter struct {
	io.Writer
	started bool
}

func (w *downloadWriter) Write(b []byte) (int, error) {
	if len(b) == 0 {
		return 0, nil
	}
	w.started = true
	return w.Writer.Write(b)
}

func (a *App) workspaceDownload(w http.ResponseWriter, r *http.Request) {
	current := r.Context().Value(sessionContextKey).(session)
	ctx := r.Context()
	host, name := r.URL.Query().Get("host"), path.Clean(r.URL.Query().Get("path"))
	out := &downloadWriter{Writer: w}
	fail := func(err error) {
		// Return a visible error before streaming, and abort a truncated download afterwards.
		if out.started {
			panic(http.ErrAbortHandler)
		}
		w.Header().Del("Content-Disposition")
		w.Header().Del("Content-Type")
		http.Error(w, err.Error(), http.StatusBadGateway)
	}
	stream := func(src string, out io.Writer) error {
		b, e := a.workspaceCall(ctx, current, rw.Request{Action: "file.open", HostID: host, Path: src})
		if e != nil {
			return e
		}
		var key string
		if e = json.Unmarshal(b, &key); e != nil {
			return e
		}
		defer func() {
			clean, cancel := context.WithTimeout(context.WithoutCancel(ctx), 4*time.Second)
			defer cancel()
			_, _ = a.workspaceCall(clean, current, rw.Request{Action: "file.cancel", ID: key})
		}()
		var offset int64
		for {
			b, e = a.workspaceCall(ctx, current, rw.Request{Action: "file.read", ID: key, Offset: offset})
			if e != nil {
				return e
			}
			var chunk rw.Output
			if e = json.Unmarshal(b, &chunk); e != nil {
				return e
			}
			if _, e = out.Write(chunk.Data); e != nil {
				return e
			}
			if chunk.Ended {
				return nil
			}
			offset = chunk.Next
		}
	}
	label := path.Base(name)
	if label == "." || label == "/" {
		label = "files"
	}
	directory := r.URL.Query().Get("directory") == "1"
	if directory {
		label += ".zip"
	}
	w.Header().Set("Content-Disposition", mime.FormatMediaType("attachment", map[string]string{"filename": label}))
	w.Header().Set("Cache-Control", "no-store")
	if !directory {
		w.Header().Set("Content-Type", "application/octet-stream")
		if e := stream(name, out); e != nil {
			fail(e)
		}
		return
	}
	w.Header().Set("Content-Type", "application/zip")
	z := zip.NewWriter(out)
	var walk func(string, string, int) error
	walk = func(src, prefix string, depth int) error {
		if depth > 128 {
			return errors.New("directory exceeds download depth")
		}
		data, e := a.workspaceCall(ctx, current, rw.Request{Action: "file.list", HostID: host, Path: src})
		if e != nil {
			return e
		}
		var list struct{ Entries []rw.Entry }
		if e = json.Unmarshal(data, &list); e != nil {
			return e
		}
		for _, entry := range list.Entries {
			if entry.Link || entry.Name == "" || entry.Name == "." || entry.Name == ".." || strings.ContainsAny(entry.Name, "/\\") {
				continue
			}
			rel := path.Join(prefix, entry.Name)
			if entry.Directory {
				if _, e = z.Create(rel + "/"); e != nil {
					return e
				}
				if e = walk(entry.Path, rel, depth+1); e != nil {
					return e
				}
			} else {
				dest, e := z.Create(rel)
				if e != nil {
					return e
				}
				if e = stream(entry.Path, dest); e != nil {
					return e
				}
			}
		}
		return nil
	}
	if e := walk(name, "", 0); e != nil {
		fail(e)
		return
	}
	if e := z.Close(); e != nil {
		fail(e)
	}
}
