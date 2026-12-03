package privilegebroker

import (
	"context"
	"encoding/binary"
	"encoding/json"
	"errors"
	"io"
	"net"
	"time"

	rw "scriptboard/internal/remoteworkspace"
)

const workspaceFileOperation = "remote_file_stream"

func isWorkspaceOperation(op string) bool {
	return op == workspaceOperation || op == workspaceStream || op == workspaceFileOperation
}

const (
	fileData byte = iota + 1
	fileEnd
	fileFailure
	fileProgress
)

func fileFrame(w io.Writer, kind byte, p []byte) error {
	var header [5]byte
	header[0] = kind
	binary.BigEndian.PutUint32(header[1:], uint32(len(p)))
	if _, err := w.Write(header[:]); err != nil {
		return err
	}
	if len(p) > 0 {
		_, err := w.Write(p)
		return err
	}
	return nil
}

type fileFrameWriter struct{ w io.Writer }

func (w fileFrameWriter) Write(p []byte) (int, error) {
	total := 0
	for len(p) > 0 {
		n := min(len(p), rw.FileBlockSize)
		if err := fileFrame(w.w, fileData, p[:n]); err != nil {
			return total, err
		}
		total += n
		p = p[n:]
	}
	return total, nil
}

type fileFrameReader struct {
	source    io.Reader
	remaining int
	progress  func(int64) error
	ended     bool
}

func (r *fileFrameReader) Read(p []byte) (int, error) {
	if r.ended {
		return 0, io.EOF
	}
	for r.remaining == 0 {
		var header [5]byte
		if _, err := io.ReadFull(r.source, header[:]); err != nil {
			if err == io.EOF {
				err = io.ErrUnexpectedEOF
			}
			return 0, err
		}
		size := binary.BigEndian.Uint32(header[1:])
		switch header[0] {
		case fileEnd:
			if size == 0 {
				r.ended = true
				return 0, io.EOF
			}
		case fileData:
			if size > 0 && size <= rw.FileBlockSize {
				r.remaining = int(size)
				continue
			}
		case fileProgress:
			if size == 8 && r.progress != nil {
				var count [8]byte
				if _, err := io.ReadFull(r.source, count[:]); err != nil {
					return 0, io.ErrUnexpectedEOF
				}
				if err := r.progress(int64(binary.BigEndian.Uint64(count[:]))); err != nil {
					return 0, err
				}
				continue
			}
		case fileFailure:
			if size > 0 && size <= 4096 {
				msg := make([]byte, size)
				if _, err := io.ReadFull(r.source, msg); err != nil {
					return 0, io.ErrUnexpectedEOF
				}
				return 0, errors.New(string(msg))
			}
		}
		return 0, errors.New("invalid file stream frame")
	}
	n, err := io.ReadFull(r.source, p[:min(len(p), r.remaining)])
	r.remaining -= n
	if err == io.EOF {
		err = io.ErrUnexpectedEOF
	}
	return n, err
}
func (c *Client) TransferFile(ctx context.Context, token string, r rw.Request, body io.Reader, out io.Writer, progress func(int64) error) error {
	req, err := workspaceRequest(token, r)
	if err != nil {
		return err
	}
	req.Operation = workspaceFileOperation
	conn, err := c.dial(ctx)
	if err != nil {
		return err
	}
	defer conn.Close()
	stop := context.AfterFunc(ctx, func() { conn.Close() })
	defer stop()
	conn.SetDeadline(time.Now().Add(25 * time.Second))
	if err = json.NewEncoder(conn).Encode(req); err != nil {
		return err
	}
	reply, err := readWireResponse(conn)
	if err != nil {
		return err
	}
	if reply.Status != statusOK {
		// Older Brokers reject this operation before acknowledging or receiving file bytes.
		if reply.ErrorCode == "request_invalid" && reply.Message == "invalid workspace request" {
			return errors.ErrUnsupported
		}
		return errors.New(reply.Message)
	}
	if _, err = conn.Write([]byte{1}); err != nil {
		return err
	}
	conn.SetDeadline(time.Time{})
	var sent chan error
	if r.Action == "upload" {
		sent = make(chan error, 1)
		go func() {
			_, e := io.CopyBuffer(fileFrameWriter{conn}, body, make([]byte, rw.FileBlockSize))
			if e == nil {
				e = fileFrame(conn, fileEnd, nil)
			}
			if e != nil {
				conn.Close()
			}
			sent <- e
		}()
	}
	if out == nil {
		out = io.Discard
	}
	_, err = io.Copy(out, &fileFrameReader{source: conn, progress: progress})
	if sent != nil {
		if err != nil {
			conn.Close()
			if closer, ok := body.(io.Closer); ok {
				closer.Close()
			}
		}
		sendErr := <-sent
		if err == nil {
			err = sendErr
		}
	}
	return err
}
func (s *Server) serveFileStream(conn net.Conn, owner string, r rw.Request) {
	if r.Action != "upload" && r.Action != "copy" && r.Action != "download" {
		writeWireResponse(conn, wireResponse{Status: statusError, Message: "unknown file stream"})
		return
	}
	writeWireResponse(conn, wireResponse{Status: statusOK})
	var ack [1]byte
	if _, err := io.ReadFull(conn, ack[:]); err != nil || ack[0] != 1 {
		return
	}
	conn.SetDeadline(time.Time{})
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go func() {
		select {
		case <-s.done:
			cancel()
			conn.Close()
		case <-ctx.Done():
		}
	}()
	var source io.Reader
	if r.Action == "upload" {
		source = &fileFrameReader{source: conn}
	} else {
		go func() { var b [1]byte; conn.Read(b[:]); cancel() }()
	}
	var progress func(int64) error
	if r.Action == "copy" {
		progress = func(n int64) error {
			var count [8]byte
			binary.BigEndian.PutUint64(count[:], uint64(n))
			return fileFrame(conn, fileProgress, count[:])
		}
	}
	err := s.workspace.TransferFile(ctx, owner, r, source, fileFrameWriter{conn}, progress)
	if err != nil {
		msg := []byte(redactedErrorCause(err))
		fileFrame(conn, fileFailure, msg[:min(len(msg), 4096)])
		return
	}
	fileFrame(conn, fileEnd, nil)
}
